use crate::types::*;
use anyhow::Result;
use holochain::prelude::*;
use holochain::sweettest::await_consistency;
use holochain::sweettest::SweetCell;
use holochain::sweettest::SweetConductor;
use rave_engine::types::entries::*;
use rave_engine::types::tags::TagFilter;
use rave_engine::types::*;
use serde::Serialize;
use serde_json::json;
use std::rc::Rc;

/// Shared topology of cells whose DHT progress matters for consistency
/// checks. `TestEnv` owns the canonical instance and hands out `Rc` clones
/// to every `UnytAgent` it spins up; each `ZomeCallManager` holds another
/// `Rc` so its `await_consistency` covers the whole test fixture, not just
/// the single agent's own cell.
#[derive(Default, Debug)]
pub struct TopologyLists {
    pub full_arc_nodes: Vec<Rc<SweetCell>>,
    pub zero_arc_nodes: Vec<Rc<SweetCell>>,
}

pub struct ZomeCallManager<'a> {
    pub cell: &'a SweetCell,
    pub conductor: &'a SweetConductor,
    pub topology: Rc<TopologyLists>,
    pub pubkey: AgentPubKey,
}

impl<'a> ZomeCallManager<'a> {
    pub fn new(
        cell: &'a SweetCell,
        conductor: &'a SweetConductor,
        topology: Rc<TopologyLists>,
    ) -> Self {
        Self {
            cell,
            conductor,
            topology,
            pubkey: cell.agent_pubkey().clone(),
        }
    }

    /// Call a zome function on the transactor zome
    pub async fn call_transactor_zome<P, R>(&self, fn_name: &str, payload: P) -> Result<R>
    where
        P: Serialize + std::fmt::Debug,
        R: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        let zome = self.cell.zome("transactor");
        log::trace!("Calling zome function {fn_name} with payload: {payload:?}");
        let result: R = self
            .conductor
            .call_fallible::<P, R>(&zome, fn_name, payload)
            .await?;
        log::trace!("Result: {result:?}");
        // Skip the implicit consistency wait on init (called before topology is
        // wired) and on reads. Reads have no causal predecessor that needs
        // settling — waiting just amplifies any prior gossip lag and burns the
        // 30s timeout on every probing read. Writes still trigger the wait so
        // a subsequent read sees the commit.
        let skip_sync =
            fn_name == "init" || fn_name.starts_with("get_") || fn_name.starts_with("search_");
        if !skip_sync {
            if let Err(e) = self.await_consistency().await {
                log::warn!("Failed to await consistency after zome call {fn_name}: {e}");
            }
        }
        Ok(result)
    }

    /// Wait for the full-arc backbone cells to agree on what they have
    /// integrated, via `holochain::sweettest::await_consistency`.
    ///
    /// Know what this does NOT cover: the primitive compares the *integrated*
    /// sets of exactly the cells it is handed, so ops authored by a zero-arc
    /// cell are absent from the comparison until the backbone already holds
    /// them. In `ArcMode::Zero` this is therefore not a "commit -> visible"
    /// barrier for client writes — it returns as soon as the backbone members
    /// agree with each other. Anything that needs a client's own write to be
    /// observable must wait on that write directly (see `await_value_visible`
    /// and `setup_test_env`'s step 4).
    pub async fn await_consistency(&self) -> Result<()> {
        if self.topology.full_arc_nodes.is_empty() {
            return Err(anyhow::anyhow!("All cells are not setup"));
        }

        let pairs = self.topology.full_arc_nodes.iter().map(|rc| rc.as_ref());
        log::trace!("Awaiting consistency for {} cells", pairs.len());
        await_consistency(pairs).await.map_err(|e| {
            // Phrase the error around what the consistency primitive actually
            // checks.
            anyhow::anyhow!(
                "ZomeCallManager::await_consistency: full-arc backbone failed \
                     to integrate every authored op: {e:?}"
            )
        })
    }

    // ========== Transaction Methods ==========

    /// Get actionable transactions
    pub async fn get_actionable_transactions(&self) -> Result<Zcr<Actionable, ActionableExpect>> {
        let payload = json!({});
        let result: Actionable = self
            .call_transactor_zome("get_actionable_transactions", payload)
            .await?;

        // Return with expect function that validates actionable transaction counts
        // Usage: .expect_param(ActionableExpect { ai: 2, as_: 0, rs: 0, re: 0, ir: 0 })
        Ok(Zcr::with_expect(
            result,
            |actionable, expected: ActionableExpect| {
                assert_eq!(
                    actionable.proposal_actionable.len(),
                    expected.ap,
                    "Actionable invoice count mismatch"
                );
                assert_eq!(
                    actionable.commitment_actionable.len(),
                    expected.ac,
                    "Actionable spend count mismatch"
                );
                assert_eq!(
                    actionable.accept_actionable.len(),
                    expected.aa,
                    "Actionable accept count mismatch"
                );
            },
        ))
    }

    /// Get all agents
    pub async fn get_all_agents(&self) -> Result<Zcr<Vec<String>>> {
        let result: Vec<String> = self.call_transactor_zome("get_all_agents", ()).await?;

        // No default expect - use .result or .expect_with() for custom validation
        Ok(Zcr::new(result))
    }

    /// Get ledger
    pub async fn get_ledger(&self) -> Result<Zcr<Ledger, Ledger>> {
        let result: Ledger = self.call_transactor_zome("get_ledger", ()).await?;

        // Return with expect function that validates ledger balance and fees
        // Usage: .expect_param(create_ledger(vec![(0, "100")], "0"))
        Ok(Zcr::with_expect(result, |ledger, expected: Ledger| {
            assert_eq!(ledger, &expected, "Ledger mismatch");
        }))
    }

    /// Initialize the agent (call init zome function)
    pub async fn init(&self) -> Result<()> {
        // Init function returns a string "Pass" on success, not ()
        let _result: String = self.call_transactor_zome("init", ()).await?;
        Ok(())
    }

    /// Unyt Bridging Agent Initiate
    pub async fn schedule_unyt_bridging_n1_collect_withdrawals(
        &self,
        payload: UnytBridgingAgentInitiateInput,
    ) -> Result<Zcr<String>> {
        let result: String = self
            .call_transactor_zome("schedule_unyt_bridging_n1_collect_withdrawals", payload)
            .await?;
        Ok(Zcr::new(result))
    }
    /// Unyt Bridging Agent Initiate
    pub async fn unyt_bridging_n2_initiate_deposit(&self) -> Result<Zcr<String>> {
        let result: String = self
            .call_transactor_zome("unyt_bridging_n2_initiate_deposit", ())
            .await?;
        Ok(Zcr::new(result))
    }
    /// Get transaction status
    pub async fn get_status(&self, address: &ActionHashB64) -> Result<Zcr<State>> {
        let hash: ActionHash = address.clone().into();
        let result: State = self.call_transactor_zome("get_status", hash).await?;

        Ok(Zcr::new(result))
    }

    /// Get all notification links
    pub async fn get_all_notification_links(&self) -> Result<Zcr<NotificationLinks>> {
        let result: NotificationLinks = self
            .call_transactor_zome("get_all_notification_links", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Ignore notification (remove from actionable)
    pub async fn ignore_notification(&self, tx: &Transaction) -> Result<()> {
        let _: () = self.call_transactor_zome("ignore_notification", tx).await?;

        Ok(())
    }

    /// Get history with pagination
    pub async fn get_history(&self, pagination: Pagination) -> Result<Zcr<History>> {
        let result: History = self.call_transactor_zome("get_history", pagination).await?;

        Ok(Zcr::new(result))
    }

    // ========== Data Blob Methods ==========

    /// Create a data blob
    pub async fn create_data_blob(&self, input: DataBlob) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self.call_transactor_zome("create_data_blob", input).await?;

        Ok(Zcr::new(result))
    }

    /// Get a data blob by hash
    pub async fn get_data_blob(&self, hash: ActionHash) -> Result<Zcr<DataBlobExt>> {
        let result: DataBlobExt = self.call_transactor_zome("get_data_blob", hash).await?;

        Ok(Zcr::new(result))
    }

    /// Update a data blob
    pub async fn update_data_blob(&self, input: UpdateDataBlobInput) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self.call_transactor_zome("update_data_blob", input).await?;

        Ok(Zcr::new(result))
    }

    /// Get all my data blobs
    pub async fn get_all_my_data_blobs(&self) -> Result<Zcr<Vec<DataBlobExt>>> {
        let result: Vec<DataBlobExt> = self
            .call_transactor_zome("get_all_my_data_blobs", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Search for data blobs by tag
    pub async fn search_data_blob(
        &self,
        input: ZomeFnInput<TagFilter>,
    ) -> Result<Zcr<Vec<Vec<DataBlobExt>>>> {
        let result: Vec<Vec<DataBlobExt>> =
            self.call_transactor_zome("search_data_blob", input).await?;

        Ok(Zcr::new(result))
    }

    /// Create a doc def
    pub async fn create_doc_def(&self, input: DocDef) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self.call_transactor_zome("create_doc_def", input).await?;

        Ok(Zcr::new(result))
    }

    /// Get a doc def by hash
    pub async fn get_doc_def(&self, hash: ActionHash) -> Result<Zcr<DocDefExt>> {
        let result: DocDefExt = self.call_transactor_zome("get_doc_def", hash).await?;

        Ok(Zcr::new(result))
    }

    /// Get all my doc defs
    pub async fn get_all_my_doc_defs(&self) -> Result<Zcr<Vec<DocDefExt>>> {
        let result: Vec<DocDefExt> = self.call_transactor_zome("get_all_my_doc_defs", ()).await?;

        Ok(Zcr::new(result))
    }

    /// Get all data blobs linked to a doc def
    pub async fn get_data_blobs_for_doc_def(
        &self,
        doc_def_hash: ActionHash,
    ) -> Result<Zcr<Vec<DataBlobExt>>> {
        let result: Vec<DataBlobExt> = self
            .call_transactor_zome("get_data_blobs_for_doc_def", doc_def_hash)
            .await?;

        Ok(Zcr::new(result))
    }

    // ========== RAVE / Parked Link Methods ==========

    /// Create a parked link
    pub async fn create_parked_link(
        &self,
        payload: CreateParkedLinkInput,
    ) -> Result<Zcr<(ActionHash, AgentPubKey)>> {
        let result: (ActionHash, AgentPubKey) = self
            .call_transactor_zome("create_parked_link", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create a parked spend
    pub async fn create_parked_spend(
        &self,
        payload: CreateParkedSpendInput,
    ) -> Result<Zcr<ActionHashB64>> {
        let result: ActionHashB64 = self
            .call_transactor_zome("create_parked_spend", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Execute a RAVE
    pub async fn execute_rave(
        &self,
        payload: RAVEExecuteInputs,
    ) -> Result<Zcr<(RAVE, ActionHash)>> {
        let result: (RAVE, ActionHash) = self.call_transactor_zome("execute_rave", payload).await?;

        Ok(Zcr::new(result))
    }

    /// Get incoming RAVEs
    pub async fn get_incoming_raves(&self) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self.call_transactor_zome("get_incoming_raves", ()).await?;
        Ok(Zcr::new(result))
    }

    /// Collect from a RAVE
    pub async fn create_collect_from_rave(&self, rave: Transaction) -> Result<Zcr<ActionHashB64>> {
        let result: ActionHashB64 = self
            .call_transactor_zome("create_collect_from_rave", rave)
            .await?;
        Ok(Zcr::new(result))
    }

    /// Get requests to execute agreements
    pub async fn get_requests_to_execute_agreements(&self) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self
            .call_transactor_zome("get_requests_to_execute_agreements", ())
            .await?;

        Ok(Zcr::new(result))
    }

    // ========== Progenitor Methods ==========

    /// Get all lanes (progenitor only)
    pub async fn get_all_lane(&self) -> Result<Zcr<Vec<LaneExt>>> {
        let result: Vec<LaneExt> = self.call_transactor_zome("get_all_lane", ()).await?;

        Ok(Zcr::new(result))
    }

    /// Initialize lane (progenitor function)
    pub async fn initialize_lane(&self, payload: LaneInit) -> Result<Zcr<ActionHashB64>> {
        let result: ActionHashB64 = self
            .call_transactor_zome("initialize_lane", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Initialize global definition (progenitor function)
    pub async fn initialize_global_definition(
        &self,
        payload: InitializeGlobalDefinition,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("initialize_global_definition", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create code template
    pub async fn create_code_template(
        &self,
        code_template: CodeTemplate,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("create_code_template", code_template)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create smart agreement
    pub async fn create_smart_agreement(
        &self,
        smart_agreement: SmartAgreement,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("create_smart_agreement", smart_agreement)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get sorted requests to spend (groups parked links by agreement)
    pub async fn get_sorted_requests_to_spend(&self) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self
            .call_transactor_zome("get_sorted_requests_to_spend", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Accept paying parked invoice (batch payment of multiple parked links)
    pub async fn accept_paying_parked_invoice(
        &self,
        payload: serde_json::Value,
    ) -> Result<Zcr<()>> {
        let result: () = self
            .call_transactor_zome("accept_paying_parked_invoice", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get parked spend entries.
    ///
    /// Inherent method (not just a trait default) so that
    /// `TransactorZomeCalls::get_parked_spend`, whose default body
    /// delegates through `self.zome_calls().get_parked_spend()`, resolves
    /// to this method when the implementor is itself a `ZomeCallManager`.
    /// Without an inherent impl, trait dispatch loops back into the
    /// default and infinite-recurses.
    pub async fn get_parked_spend(&self) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self.call_transactor_zome("get_parked_spend", ()).await?;

        Ok(Zcr::new(result))
    }

    /// Parked links to `ea_id` where the caller is the executor — the exact
    /// read the bridging agent does internally before it will act.
    pub async fn get_parked_links_by_ea(&self, ea_id: ActionHash) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self
            .call_transactor_zome("get_parked_links_by_ea", ea_id)
            .await?;

        Ok(Zcr::new(result))
    }

    pub async fn get_parked_link_standing(
        &self,
        link: ActionHash,
    ) -> Result<Zcr<ParkedLinkStanding>> {
        let result: ParkedLinkStanding = self
            .call_transactor_zome("get_parked_link_standing", link)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all my smart agreements
    pub async fn get_all_my_smart_agreements(&self) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        let result: Vec<Vec<SmartAgreementExt>> = self
            .call_transactor_zome("get_all_my_smart_agreements", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get code templates library (only latest versions)
    pub async fn get_code_templates_lib(&self) -> Result<Zcr<Vec<CodeTemplateExt>>> {
        let result: Vec<CodeTemplateExt> = self
            .call_transactor_zome("get_code_templates_lib", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get code templates by tag type
    pub async fn get_code_templates_by_folder(
        &self,
        folder: ZomeFnInput<FolderType>,
    ) -> Result<Zcr<Vec<Vec<CodeTemplateExt>>>> {
        let result: Vec<Vec<CodeTemplateExt>> = self
            .call_transactor_zome("get_code_templates_by_folder", folder)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all code template versions
    pub async fn get_code_templates_lib_all(&self) -> Result<Zcr<Vec<Vec<CodeTemplateExt>>>> {
        let result: Vec<Vec<CodeTemplateExt>> = self
            .call_transactor_zome("get_code_templates_lib_all", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Update code template
    pub async fn update_code_template(
        &self,
        updated_code_template: UpdateCodeTemplateInput,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("update_code_template", updated_code_template)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Update smart agreement
    pub async fn update_smart_agreement(
        &self,
        updated_smart_agreement: UpdateSmartAgreementInput,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("update_smart_agreement", updated_smart_agreement)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Search smart agreements by tag
    pub async fn search_smart_agreement(
        &self,
        tag: ZomeFnInput<TagFilter>,
    ) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        let result: Vec<Vec<SmartAgreementExt>> = self
            .call_transactor_zome("search_smart_agreement", tag)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all smart agreements by tag type
    pub async fn get_all_smart_agreements(
        &self,
        tag: ZomeFnInput<FolderType>,
    ) -> Result<Zcr<Vec<Vec<SmartAgreementExt>>>> {
        let result: Vec<Vec<SmartAgreementExt>> = self
            .call_transactor_zome("get_all_smart_agreements", tag)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all versions of a smart agreement
    pub async fn get_smart_agreement_all_versions(
        &self,
        agreement_hash: ActionHash,
    ) -> Result<Zcr<SmartAgreementWithVersion>> {
        let result: SmartAgreementWithVersion = self
            .call_transactor_zome("get_smart_agreement_all_versions", agreement_hash)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get current global definition
    pub async fn get_current_global_definition(&self) -> Result<Zcr<GlobalDefinitionExt>> {
        let result: GlobalDefinitionExt = self
            .call_transactor_zome("get_current_global_definition", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// The newest definition, pending or not: what the next write replaces.
    pub async fn get_latest_global_definition(&self) -> Result<Zcr<GlobalDefinitionExt>> {
        let result: GlobalDefinitionExt = self
            .call_transactor_zome("get_latest_global_definition", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create conversion table (only pricing oracle can create; validation enforces)
    pub async fn create_conversion_table(
        &self,
        payload: ConversionTable,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("create_conversion_table", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get latest conversion sheet by timestamp
    pub async fn get_latest_conversion_sheet(&self) -> Result<Zcr<ConversionSheetExt>> {
        let result: ConversionSheetExt = self
            .call_transactor_zome("get_latest_conversion_sheet", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all conversion sheets (ordered by timestamp descending)
    pub async fn get_all_conversion_sheets(&self) -> Result<Zcr<Vec<ConversionSheetExt>>> {
        let result: Vec<ConversionSheetExt> = self
            .call_transactor_zome("get_all_conversion_sheets", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Update lane basic properties
    pub async fn update_lane_basic_properties(
        &self,
        updated_properties: LaneBasicPropertiesExt,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("update_lane_basic_properties", updated_properties)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Replaces the newest version of a lane's definition, placed at its expiry.
    pub async fn update_lane_definition(
        &self,
        update: LaneDefinitionCreate,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("update_lane_definition", update)
            .await?;

        Ok(Zcr::new(result))
    }

    pub async fn get_lane_definitions_in_force(
        &self,
        newest: Vec<ActionHash>,
    ) -> Result<Zcr<Vec<ActionHash>>> {
        let result: Vec<ActionHash> = self
            .call_transactor_zome("get_lane_definitions_in_force", newest)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get global units details
    pub async fn get_global_units_details(&self) -> Result<Zcr<Vec<UnitDefinitionExt>>> {
        let result: Vec<UnitDefinitionExt> = self
            .call_transactor_zome("get_global_units_details", ())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Update unit definition
    pub async fn update_unit_def(
        &self,
        unit_def: UnitDefinitionExt,
    ) -> Result<Zcr<(String, ActionHash)>> {
        let result: (String, ActionHash) = self
            .call_transactor_zome("update_unit_def", unit_def)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Add global units
    pub async fn add_global_units(&self, payload: AddLaneUnit) -> Result<Zcr<u8>> {
        let result: u8 = self
            .call_transactor_zome("add_global_units", payload)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Initiate credit check
    pub async fn initiate_credit_check(
        &self,
        lane_definitions: Vec<ActionHash>,
    ) -> Result<Zcr<()>> {
        let result: () = self
            .call_transactor_zome("initiate_credit_check", lane_definitions)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get my current applied credit limit
    pub async fn get_my_current_applied_credit_limit(
        &self,
        lane_definitions: Vec<ActionHash>,
    ) -> Result<Zcr<UnitMap>> {
        let result: UnitMap = self
            .call_transactor_zome(
                "get_my_current_applied_credit_limit",
                ZomeFnInput::new(lane_definitions, Some(false)),
            )
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get smart agreement by hash
    pub async fn get_smart_agreement(&self, hash: &ActionHash) -> Result<Zcr<SmartAgreementExt>> {
        let result: SmartAgreementExt = self
            .call_transactor_zome("get_smart_agreement", hash.clone())
            .await?;

        Ok(Zcr::new(result))
    }

    /// Get all my nameable_unit units
    pub async fn get_all_my_nameable_units(&self) -> Result<Zcr<Vec<Transaction>>> {
        let result: Vec<Transaction> = self
            .call_transactor_zome("get_all_my_nameable_units", ())
            .await?;

        Ok(Zcr::new(result))
    }

    // ===== Negotiation Phase Methods =====

    /// Create a proposal
    pub async fn create_proposal(
        &self,
        proposal_input: ProposalInput,
    ) -> Result<Zcr<ActionHashB64>> {
        let result: ActionHashB64 = self
            .call_transactor_zome("create_proposal", proposal_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create a counter-proposal
    /// Automatically generates a note if pubkey is available
    pub async fn create_counter_proposal(
        &self,
        previous_proposal: &ActionHashB64,
        amount: UnitMap,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} counter-proposing", self.pubkey);
        let counter_proposal_input = CounterProposalInput {
            previous_proposal: previous_proposal.clone(),
            amount,
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_counter_proposal", counter_proposal_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Reject a proposal
    /// Automatically generates a note if pubkey is available
    pub async fn create_reject_proposal(
        &self,
        proposal: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} rejecting proposal", self.pubkey);
        let reject_input = RejectInput {
            proposal: proposal.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_reject_proposal", reject_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Agree to a proposal
    /// Automatically generates a note if pubkey is available
    pub async fn create_commit_to_proposal(
        &self,
        proposal: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} agreeing to proposal", self.pubkey);
        let commitment_input = CommitmentToProposalInput {
            proposal: proposal.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_commit_to_proposal", commitment_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create a commitment to a proposal
    pub async fn create_commitment(
        &self,
        commitment_input: CommitmentInput,
    ) -> Result<Zcr<ActionHashB64>> {
        let result: ActionHashB64 = self
            .call_transactor_zome("create_commitment", commitment_input)
            .await?;

        Ok(Zcr::new(result))
    }

    pub async fn get_transaction(&self, hash: &ActionHashB64) -> Result<Zcr<Transaction>> {
        let hash: ActionHash = hash.clone().into();
        let result: Transaction = self.call_transactor_zome("get_transaction", hash).await?;
        Ok(Zcr::new(result))
    }

    pub async fn get_chain_standing(&self, agent: &AgentPubKey) -> Result<Zcr<ChainStanding>> {
        let result: ChainStanding = self
            .call_transactor_zome("get_chain_standing", agent.clone())
            .await?;
        Ok(Zcr::new(result))
    }

    pub async fn get_recovered_commitments(&self) -> Result<Zcr<Vec<RecoveredCommitment>>> {
        let result: Vec<RecoveredCommitment> = self
            .call_transactor_zome("get_recovered_commitments", ())
            .await?;
        Ok(Zcr::new(result))
    }

    /// Create a accept in response to a commitment
    /// Automatically generates a note if pubkey is available
    pub async fn create_accept(&self, commitment: &ActionHashB64) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} accepting commitment", self.pubkey);
        let accept_input = AcceptInput {
            commitment: commitment.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_accept", accept_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create a receipt in response to a accept
    /// Automatically generates a note if pubkey is available
    pub async fn create_receipt_for_accept(
        &self,
        old_accept: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} creating receipt", self.pubkey);
        let receipt_input = ReceiptInput {
            hash: old_accept.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_receipt_for_accept", receipt_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Create a receipt in response to a rave
    /// Automatically generates a note if pubkey is available
    pub async fn create_receipt_from_rave(
        &self,
        rave: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} creating receipt", self.pubkey);
        let receipt_input = ReceiptInput {
            hash: rave.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_receipt_from_rave", receipt_input)
            .await?;

        Ok(Zcr::new(result))
    }

    /// Reclaim committed balance after rejection
    /// Automatically generates a note if pubkey is available
    pub async fn create_reclaim_balance(
        &self,
        rejection: &ActionHashB64,
    ) -> Result<Zcr<ActionHashB64>> {
        let note = format!("{} reclaiming balance", self.pubkey);
        let reclaim_input = ReclaimInput {
            rejection: rejection.clone(),
            note: Some(note),
        };

        let result: ActionHashB64 = self
            .call_transactor_zome("create_reclaim_balance", reclaim_input)
            .await?;

        Ok(Zcr::new(result))
    }

    // ========== Migration Methods ==========

    pub async fn drop_off_fees(&self) -> Result<Zcr<String>> {
        let result: String = self.call_transactor_zome("drop_off_fees", ()).await?;
        Ok(Zcr::new(result))
    }

    pub async fn prepare_closing_summary(
        &self,
        target_dna_hash: DnaHash,
    ) -> Result<rave_engine::types::entries::migration::v0_2::PrepareCloseResponse> {
        let result: rave_engine::types::entries::migration::v0_2::PrepareCloseResponse = self
            .call_transactor_zome("prepare_closing_summary", target_dna_hash)
            .await?;
        Ok(result)
    }

    /// The closing summary the agent WOULD commit, at the extern boundary
    /// (the wire shape the UI's preview consumes).
    pub async fn preview_migration_state(
        &self,
    ) -> Result<Zcr<rave_engine::types::entries::migration::v0_2::SummaryState>> {
        let result: rave_engine::types::entries::migration::v0_2::SummaryState = self
            .call_transactor_zome("preview_migration_state", ())
            .await?;
        Ok(Zcr::new(result))
    }

    pub async fn request_close_check(
        &self,
        request: rave_engine::types::entries::migration::v0_2::CloseCheckRequest,
    ) -> Result<rave_engine::types::entries::migration::v0_2::CloseCheckResponse> {
        let result: rave_engine::types::entries::migration::v0_2::CloseCheckResponse = self
            .call_transactor_zome("request_close_check", request)
            .await?;
        Ok(result)
    }

    pub async fn close_agent_chain(
        &self,
        payload: rave_engine::types::entries::migration::v0_2::SummaryStatePayload,
    ) -> Result<Zcr<ActionHash>> {
        let result: ActionHash = self
            .call_transactor_zome("close_agent_chain", payload)
            .await?;
        Ok(Zcr::new(result))
    }

    /// The app's close arc in one call: prepare, ask the GD's closing notaries
    /// in order until the threshold have approved, skipping any notary that
    /// errors or refuses (the substitution path), then close.
    pub async fn close_after_notary_checks(
        &self,
        target_dna_hash: DnaHash,
    ) -> Result<Zcr<ActionHash>> {
        use rave_engine::types::entries::migration::v0_2::*;
        let prepared = self.prepare_closing_summary(target_dna_hash).await?;
        let mut approvals: u32 = 0;
        for notary in &prepared.closing_notaries {
            if approvals >= prepared.closing_threshold {
                break;
            }
            match self
                .request_close_check(CloseCheckRequest {
                    notary: notary.clone(),
                    payload: prepared.payload.clone(),
                })
                .await
            {
                Ok(CloseCheckResponse::Approved) => approvals += 1,
                Ok(other) => {
                    log::warn!("notary {notary:?} did not approve ({other:?}); substituting");
                }
                Err(e) => {
                    log::warn!("notary {notary:?} unreachable ({e:?}); substituting");
                }
            }
        }
        if approvals < prepared.closing_threshold {
            return Err(anyhow::anyhow!(
                "{approvals} of {} notaries approved the close",
                prepared.closing_threshold
            ));
        }
        self.close_agent_chain(prepared.payload).await
    }

    pub async fn get_migration_close_state(
        &self,
    ) -> Result<Zcr<rave_engine::types::entries::migration::v0_2::CommittedClose>> {
        let result: rave_engine::types::entries::migration::v0_2::CommittedClose = self
            .call_transactor_zome("get_migration_close_state", ())
            .await?;
        Ok(Zcr::new(result))
    }

    pub async fn notary_attest_close(
        &self,
        agent_pubkey: AgentPubKey,
    ) -> Result<rave_engine::types::entries::migration::v0_2::AttestCloseResponse> {
        let result: rave_engine::types::entries::migration::v0_2::AttestCloseResponse = self
            .call_transactor_zome("notary_attest_close", agent_pubkey)
            .await?;
        Ok(result)
    }

    /// Ask each of `notaries` (cells serving the predecessor DNA) to attest
    /// `agent_pubkey`'s close and combine their signatures into the
    /// `init_properties` a successor cell installs with, as the
    /// migration-service does. Errors unless every notary attests the same
    /// close.
    pub async fn attested_migration_package(
        notaries: &[ZomeCallManager<'_>],
        agent_pubkey: AgentPubKey,
    ) -> Result<rave_engine::types::entries::migration::v0_2::MigrationInitRequest> {
        use rave_engine::types::entries::migration::v0_2::{
            AttestCloseResponse, MigrationInitRequest,
        };
        let mut package: Option<MigrationInitRequest> = None;
        for notary in notaries {
            let AttestCloseResponse::Attested {
                payload,
                close_action,
                notary_signature,
            } = notary.notary_attest_close(agent_pubkey.clone()).await?
            else {
                return Err(anyhow::anyhow!(
                    "expected every notary to attest the close of {agent_pubkey:?}"
                ));
            };
            let package = package.get_or_insert_with(|| MigrationInitRequest {
                payload: payload.clone(),
                notary_signatures: Vec::new(),
                close_action: close_action.clone(),
            });
            if package.payload != payload || package.close_action != close_action {
                return Err(anyhow::anyhow!(
                    "notaries attested different closes for {agent_pubkey:?}"
                ));
            }
            package.notary_signatures.push(notary_signature);
        }
        package.ok_or_else(|| anyhow::anyhow!("no notary to attest the close"))
    }

    /// Whether this cell's chain opened from migration `init_properties`. As the
    /// cell's first zome call this also drives its lazy `init`, so a migrating
    /// cell both opens its chain and reports `true` here; a fresh install
    /// reports `false`.
    pub async fn verify_if_migrated(&self) -> Result<bool> {
        self.call_transactor_zome("verify_if_migrated", ()).await
    }

    /// The migrated agreement state this chain COMMITTED at open — the
    /// independent new-chain read a post-open verify cross-checks the fetched
    /// close package against. `None` on a chain that did not migrate.
    pub async fn get_opened_agreement_state(
        &self,
    ) -> Result<Option<migration::v0_2::OpenedAgreementState>> {
        self.call_transactor_zome("get_opened_agreement_state", ())
            .await
    }
}

// `ZomeCallManager` is its own `zome_calls()` target — `new()` borrows the
// same refs and clones the `Rc` topology. The trait's default method bodies
// then resolve to the inherent `ZomeCallManager` methods (inherent wins
// over trait), so no recursion.
#[async_trait::async_trait(?Send)]
impl<'a> crate::zome_call_trait::TransactorZomeCalls for ZomeCallManager<'a> {
    fn zome_calls(&self) -> ZomeCallManager<'_> {
        ZomeCallManager::new(self.cell, self.conductor, self.topology.clone())
    }
}
