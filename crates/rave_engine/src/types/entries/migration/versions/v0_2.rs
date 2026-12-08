use crate::types::{CarryForwardUnits, RAVEOutput, UnitMap, RAVE};
use hdi::prelude::*;
use hdk::prelude::SignedWarrant;

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq)]
pub struct SummaryStatePayload {
    /// The agent whose chain is closing. Both validators bind it to the
    /// committing author (close: the closing agent; open: the opening agent),
    /// so an attested payload belongs to one agent and cannot be replayed by
    /// another.
    pub agent_pubkey: AgentPubKey,
    /// The DNA being closed (this chain's own DNA at close; the predecessor from
    /// the new chain's view). The open validator looks this up in the target GD's
    /// `opening_predecessors` to find the trusted notary set.
    pub source_dna_hash: DnaHash,
    /// The successor DNA this close is bound to (single-landing). The close
    /// validator requires it in the source GD's `upgrade_targets`; the open
    /// validator requires it to equal the DNA being opened, so the same close
    /// cannot open on any other version.
    pub target_dna_hash: DnaHash,
    pub closing_state: SummaryState,
    /// The agent's chain top when the close was prepared. The close validator
    /// requires the `ClosingStateSummary`'s `prev_action` to equal it, so any
    /// chain activity after preparing voids the prepared payload.
    pub chain_top: ActionHash,
}

// NB: `SummaryState` cannot derive `Eq` because `agreement_carry_forward`
// carries `serde_json::Value` (via `AgreementCarryForward.carryover`), which is
// `PartialEq` but not `Eq` — same reason `RAVEOutput` is `PartialEq`-only.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct SummaryState {
    pub opening_balance: UnitMap,
    pub opening_carry_forward_units: CarryForwardUnits,
    pub closing_balance: UnitMap,
    pub closing_carry_forward_units: CarryForwardUnits,
    pub summary_tx: SummaryTx,
    /// Per-agreement carry-forward state migrated across the DNA upgrade. One
    /// entry per agreement this agent executed whose latest RAVE carried a
    /// `carryover`, a `locked` balance or a `credit_limit`.
    pub agreement_carry_forward: Vec<AgreementCarryForward>,
}

#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq, Default)]
pub struct SummaryTx {
    pub proposals: Vec<ActionHash>,
    pub commitments: Vec<ActionHash>,
    pub accepts: Vec<ActionHash>,
    pub receipts: Vec<ActionHash>,
    pub rejects: Vec<ActionHash>,
    pub reclaims: Vec<ActionHash>,
    pub spend_links: Vec<ActionHash>,
}

impl SummaryTx {
    /// Adds every transaction `more` lists to the end of its list here.
    pub fn append(&mut self, more: SummaryTx) {
        let SummaryTx {
            proposals,
            commitments,
            accepts,
            receipts,
            rejects,
            reclaims,
            spend_links,
        } = more;
        self.proposals.extend(proposals);
        self.commitments.extend(commitments);
        self.accepts.extend(accepts);
        self.receipts.extend(receipts);
        self.rejects.extend(rejects);
        self.reclaims.extend(reclaims);
        self.spend_links.extend(spend_links);
    }
}

/// Carry-forward state for a single smart agreement, snapshotted at close and
/// pulled on the first execution after migration via the `GetCarryForward`
/// input rule. Keyed on the **predecessor (old-DNA) agreement ActionHash** —
/// the immutable, stable cross-migration reference — not the mutable title.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq)]
pub struct AgreementCarryForward {
    /// The old-DNA `SmartAgreement` ActionHash (== `RAVE.smart_agreement`).
    pub smart_agreement_hash: ActionHash,
    /// Action hash of the latest RAVE for this agreement on the old chain
    /// (provenance + the value the close validator re-derives and asserts).
    pub last_execution_action_hash: ActionHash,
    /// The latest RAVE's `output.carryover` — persistent state fed into the
    /// next execution.
    #[serde(deserialize_with = "crate::types::bounded_value::deserialize")]
    pub carryover: serde_json::Value,
    /// The latest RAVE's `output.locked`: held conserved funds. Carried so a
    /// lock is neither lost nor inflated across a version cutover (it is
    /// conserved fuel).
    pub locked: Option<UnitMap>,
    /// The latest RAVE's `output.credit_limit`. The agent's balance carries in
    /// `closing_balance`, so without its limit a migrated agent reopens owing
    /// more than a from-zero limit allows.
    pub credit_limit: Option<UnitMap>,
}

/// The per-agreement carry-forward section of a close: what
/// [`carry_forward_of`] gives for the newest run of each agreement an agent
/// executed, ordered by `smart_agreement_hash`. The close-time generator
/// (coordinator) and the close validator (integrity) both build it here, so
/// the two cannot drift.
pub fn expected_agreement_carry_forward(
    carried: impl IntoIterator<Item = Option<AgreementCarryForward>>,
) -> Vec<AgreementCarryForward> {
    let mut carried: Vec<AgreementCarryForward> = carried.into_iter().flatten().collect();
    carried.sort_by(|a, b| a.smart_agreement_hash.cmp(&b.smart_agreement_hash));
    carried
}

/// What `rave`, the newest run of its agreement, carries across a migration,
/// if anything. An agreement is carried when its newest run carries a
/// `carryover`, a `locked` balance or a `credit_limit`: all agreement-lineage
/// state a fresh chain cannot rebuild. Every agreement emitting a
/// `credit_limit` is carried, not just one whose rules can pull it back: the
/// rest ride along for audit.
pub fn carry_forward_of(run: ActionHash, rave: RAVE) -> Option<AgreementCarryForward> {
    let RAVE {
        smart_agreement,
        output,
        ..
    } = rave;
    let RAVEOutput {
        carryover,
        locked,
        credit_limit,
        ..
    } = *output;
    if carryover.is_none() && locked.is_none() && credit_limit.is_none() {
        return None;
    }
    Some(AgreementCarryForward {
        smart_agreement_hash: smart_agreement,
        last_execution_action_hash: run,
        carryover: carryover.unwrap_or(serde_json::Value::Null),
        locked,
        credit_limit,
    })
}

/// What a notary signs once the chain has closed: the closed payload and the
/// `CloseChain` action that ended the chain.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq)]
pub struct CloseAttestation {
    pub payload: SummaryStatePayload,
    pub close_action: ActionHash,
}

/// One notary's signature over a `CloseAttestation`, tagged with the signing
/// key so validators can check the signer against the GD's notary list.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq)]
pub struct NotarySignature {
    pub notary: AgentPubKey,
    pub signature: Signature,
}

/// What `prepare_closing_summary` hands the closing agent: the payload the
/// notaries check, plus the closing pair (N, M) from the current GD so the
/// caller knows whom to ask and how many must approve.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct PrepareCloseResponse {
    pub payload: SummaryStatePayload,
    /// N, from the old DNA's GD.
    pub closing_notaries: Vec<AgentPubKey>,
    /// M.
    pub closing_threshold: u32,
}

/// Ask one notary (`notary`) to check `payload` before the close: the input to
/// `request_close_check`, which forwards the payload to the notary's
/// `notary_check_closing_summary`.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct CloseCheckRequest {
    pub notary: AgentPubKey,
    pub payload: SummaryStatePayload,
}

/// A notary's verdict on a payload before the close. It carries no signature:
/// a notary attests only a chain that has closed.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub enum CloseCheckResponse {
    /// The payload matches the agent's chain at its current top.
    Approved,
    /// Hard stop: the requesting agent carries warrants.
    Warranted(Vec<SignedWarrant>),
    /// Chain top or recompute mismatch: the caller retries or re-prepares.
    StateMismatch,
    /// Transient: the notary could not (yet) verify. Try again or substitute.
    UnableToVerify,
    /// This node is not a closing notary in its current GlobalDefinition.
    NotAClosingNotary,
    /// The payload's target is not in the current GlobalDefinition's
    /// `upgrade_targets`.
    TargetNotApproved,
}

/// An agent's close as read from its own chain (`get_migration_close_state`):
/// the committed payload and the `CloseChain` action that anchors `open_chain`
/// on the successor DNA.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct CommittedClose {
    pub payload: SummaryStatePayload,
    pub close_action: ActionHash,
}

// One short-lived response per call (never stored in bulk), so the size gap
// between `Attested` and the unit variants is immaterial; boxing the payload
// would only add construction friction to this wire type.
#[allow(clippy::large_enum_variant)]
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub enum AttestCloseResponse {
    /// The chain is closed with this payload directly before its `CloseChain`,
    /// and this notary signed the `CloseAttestation`.
    Attested {
        payload: SummaryStatePayload,
        /// The old chain's `CloseChain` action, the `open_chain` anchor.
        close_action: ActionHash,
        notary_signature: NotarySignature,
    },
    Warranted(Vec<SignedWarrant>),
    /// No attestable close: no `ClosingStateSummary` directly before the
    /// `CloseChain` at the chain's head, or one that this notary's own rerun of
    /// the close validator refuses or whose definition the progenitor did not
    /// write.
    NoCloseFound,
    /// Retryable: the chain is not (visibly) closed yet, or a read failed.
    UnableToVerify,
    /// This node is not a closing notary in its current GlobalDefinition.
    NotAClosingNotary,
}

/// The package a migrating agent installs the successor with, as its
/// `init_properties`: at least the successor's threshold of signatures over
/// `CloseAttestation { payload, close_action }`.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes)]
pub struct MigrationInitRequest {
    pub payload: SummaryStatePayload,
    pub notary_signatures: Vec<NotarySignature>,
    /// The old chain's `CloseChain` action, the `open_chain` anchor.
    pub close_action: ActionHash,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::chain::TestChain;
    use crate::types::{RAVEInput, RAVEInputHandler, Runs};

    fn only_credit_limit(amount: &str) -> RAVEOutput {
        RAVEOutput {
            unyt_allocation: None,
            credit_limit: Some(UnitMap::from(vec![(1u32, amount)])),
            locked: None,
            carryover: None,
            computed_values: None,
        }
    }

    fn nothing_carried() -> RAVEOutput {
        RAVEOutput {
            unyt_allocation: None,
            credit_limit: None,
            locked: None,
            carryover: None,
            computed_values: None,
        }
    }

    fn run(agreement: u8, output: RAVEOutput) -> Entry {
        Entry::try_from(RAVE {
            code_template: ActionHash::from_raw_36(vec![9; 36]),
            smart_agreement: ActionHash::from_raw_36(vec![agreement; 36]),
            required_inputs: Box::new(RAVEInput::new(
                RAVEInputHandler::default(),
                RAVEInputHandler::default(),
            )),
            output: Box::new(output),
            global_definition: ActionHash::from_raw_36(vec![8; 36]),
            lane_definitions: vec![],
            executed_timestamp: Timestamp::from_micros(0),
        })
        .expect("serialize the RAVE")
    }

    /// The carry-forward section of a chain holding `runs`, oldest first.
    fn carried_by(runs: Vec<(u8, RAVEOutput)>) -> (TestChain, Vec<AgreementCarryForward>) {
        let mut chain = TestChain::new(AgentPubKey::from_raw_36(vec![0; 36]));
        for (at, (agreement, output)) in runs.into_iter().enumerate() {
            chain.push_entry::<RAVE>(Timestamp::from_micros(at as i64), run(agreement, output));
        }
        let newest = Runs::new(chain.walk())
            .latest_of_each()
            .expect("a walk of a chain in memory");
        (
            chain,
            expected_agreement_carry_forward(
                newest
                    .into_iter()
                    .map(|(run, rave)| carry_forward_of(run, rave)),
            ),
        )
    }

    /// The close generator and the close validator share this function, so a
    /// wrong pick is agreed on by every peer and no validation catches it.
    #[test]
    fn the_latest_rave_wins_per_agreement() {
        let (chain, carried) = carried_by(vec![
            (1, only_credit_limit("100")),
            (1, only_credit_limit("200")),
        ]);

        assert_eq!(carried.len(), 1, "one agreement, one entry");
        assert_eq!(
            carried[0].credit_limit,
            Some(UnitMap::from(vec![(1u32, "200")])),
            "the newest RAVE's credit limit must win, not the first seen"
        );
        assert_eq!(
            &carried[0].last_execution_action_hash,
            chain.top().action_address(),
            "the entry must name the RAVE its value came from"
        );
    }

    #[test]
    fn a_credit_limit_alone_carries_and_a_later_empty_rave_drops_it() {
        let (_, carried) = carried_by(vec![
            (1, only_credit_limit("100")),
            (2, only_credit_limit("500")),
            (3, nothing_carried()),
            (2, nothing_carried()),
        ]);

        assert_eq!(
            carried.len(),
            1,
            "only the agreement whose latest RAVE still carries state: {carried:?}"
        );
        assert_eq!(
            carried[0].smart_agreement_hash,
            ActionHash::from_raw_36(vec![1; 36])
        );
        assert_eq!(
            carried[0].credit_limit,
            Some(UnitMap::from(vec![(1u32, "100")]))
        );
        assert_eq!(carried[0].carryover, serde_json::Value::Null);
        assert_eq!(carried[0].locked, None);
    }

    /// The close validator compares the committed `carryover` (decoded out of a
    /// serialized `SummaryState`) against the value recomputed straight from the
    /// RAVE. That equality only holds if a `serde_json::Value` survives the
    /// `SummaryState` messagepack round-trip unchanged. Stress it with a mix of
    /// string, integer, float, nested-object and array values.
    #[test]
    fn carryover_survives_summary_state_round_trip() {
        let carryover = serde_json::json!({
            "0xe3e064": "100",
            "count": 7,
            "ratio": 3.5,
            "nested": { "list": [1, 2, 3], "flag": true, "none": null }
        });
        let state = SummaryState {
            opening_balance: UnitMap::new(),
            opening_carry_forward_units: CarryForwardUnits::new(),
            closing_balance: UnitMap::new(),
            closing_carry_forward_units: CarryForwardUnits::new(),
            summary_tx: SummaryTx {
                proposals: vec![],
                commitments: vec![],
                accepts: vec![],
                receipts: vec![],
                rejects: vec![],
                reclaims: vec![],
                spend_links: vec![],
            },
            agreement_carry_forward: vec![AgreementCarryForward {
                smart_agreement_hash: ActionHash::from_raw_36(vec![1; 36]),
                last_execution_action_hash: ActionHash::from_raw_36(vec![2; 36]),
                carryover: carryover.clone(),
                locked: Some(UnitMap::from(vec![(0u32, "42"), (2u32, "7")])),
                credit_limit: None,
            }],
        };

        let bytes: SerializedBytes = state.clone().try_into().expect("encode SummaryState");
        let decoded = SummaryState::try_from(bytes).expect("decode SummaryState");

        assert_eq!(
            decoded.agreement_carry_forward[0].carryover, carryover,
            "carryover must survive the SummaryState serialization round-trip"
        );
        assert_eq!(
            decoded, state,
            "the full SummaryState must round-trip unchanged"
        );
    }

    /// Notaries sign the serialized `CloseAttestation`; the open validator
    /// re-serializes the decoded one to verify those signatures. The signature
    /// only holds if encode, decode, encode is byte-identical.
    #[test]
    fn close_attestation_bytes_are_stable_across_round_trip() {
        let payload = SummaryStatePayload {
            agent_pubkey: AgentPubKey::from_raw_36(vec![3; 36]),
            source_dna_hash: DnaHash::from_raw_36(vec![4; 36]),
            target_dna_hash: DnaHash::from_raw_36(vec![8; 36]),
            closing_state: SummaryState {
                opening_balance: UnitMap::new(),
                opening_carry_forward_units: CarryForwardUnits::new(),
                closing_balance: UnitMap::new(),
                closing_carry_forward_units: CarryForwardUnits::new(),
                summary_tx: SummaryTx {
                    proposals: vec![ActionHash::from_raw_36(vec![7; 36])],
                    commitments: vec![],
                    accepts: vec![],
                    receipts: vec![],
                    rejects: vec![],
                    reclaims: vec![],
                    spend_links: vec![],
                },
                agreement_carry_forward: vec![AgreementCarryForward {
                    smart_agreement_hash: ActionHash::from_raw_36(vec![1; 36]),
                    last_execution_action_hash: ActionHash::from_raw_36(vec![2; 36]),
                    carryover: serde_json::json!({ "k": [1, 2.5, "s", null, true] }),
                    locked: None,
                    credit_limit: Some(UnitMap::from(vec![(1u32, "200")])),
                }],
            },
            chain_top: ActionHash::from_raw_36(vec![5; 36]),
        };

        let attestation = CloseAttestation {
            payload,
            close_action: ActionHash::from_raw_36(vec![6; 36]),
        };

        let bytes: SerializedBytes = attestation.try_into().expect("encode attestation");
        let decoded = CloseAttestation::try_from(bytes.clone()).expect("decode attestation");
        let re_encoded: SerializedBytes = decoded.try_into().expect("re-encode attestation");

        assert_eq!(
            bytes.bytes(),
            re_encoded.bytes(),
            "notary signatures are made and verified over these bytes"
        );
    }
}

/// The opened chain's migrated agreement state, read back from the committed
/// `OpeningStateSummary` — the independent new-chain half of a post-open
/// verify: the router-fetched close package on one side, what the chain
/// actually committed on the other (a count taken from the package alone
/// compares a value against itself). Identity fields let the caller match the
/// read to one specific migration.
#[derive(Serialize, Deserialize, Debug, Clone, SerializedBytes, PartialEq, Eq)]
pub struct OpenedAgreementState {
    pub agent_pubkey: AgentPubKey,
    pub source_dna_hash: DnaHash,
    pub target_dna_hash: DnaHash,
    /// The carried agreements' predecessor `SmartAgreement` hashes, sorted —
    /// set-level identity, so a count-preserving substitution still
    /// mismatches. The count is `agreement_hashes.len()`, deliberately not a
    /// separate field: two fields that must agree hand a verifier a
    /// disagreement channel.
    pub agreement_hashes: Vec<ActionHash>,
}
