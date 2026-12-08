use hdk::prelude::*;
use transactor_integrity::prelude::*;

/// `entry` as `author` commits it, under its entry type's slot.
pub fn entry_record<T: DeclaredEntryType>(author: &AgentPubKey, entry: T) -> Record
where
    Entry: TryFrom<T, Error = WasmError>,
{
    let entry = Entry::try_from(entry).expect("encode entry");
    let create = record_of(
        author,
        ActionData::Create(CreateData {
            entry_type: EntryType::App(AppEntryDef {
                entry_index: T::ENTRY_DEF_INDEX,
                zome_index: ZomeIndex(0),
                visibility: EntryVisibility::Public,
            }),
            entry_hash: EntryHash::with_data_sync(&entry),
        }),
    );
    Record::new(create.signed_action, RecordEntry::Present(entry))
}

/// A proposal leaving its author holding `balance`.
pub fn proposal_holding(balance: &str) -> Entry {
    Entry::try_from(Proposal {
        proposed_amount: UnitMap::new(),
        counterparty: agent(2),
        payload: Payload::None,
        timestamp: Timestamp::from_micros(0),
        previous_proposal_hash: None,
        ledger: Ledger::new(vec![(0, balance)], vec![], vec![], vec![]),
        fee: UnitMap::new(),
        global_definition: ActionHash::from_raw_36(vec![4; 36]),
        lane_definitions: vec![],
    })
    .expect("encode a proposal")
}

pub fn transactor_zome_info() -> ZomeInfo {
    ZomeInfo {
        name: "transactor".to_string().into(),
        id: 0u8.into(),
        properties: SerializedBytes::default(),
        entry_defs: EntryDefs(Default::default()),
        extern_fns: Default::default(),
        zome_types: ScopedZomeTypesSet {
            entries: ScopedZomeTypes(vec![(
                ZomeIndex(0),
                (0..EntryTypesUnit::len()).map(EntryDefIndex).collect(),
            )]),
            links: ScopedZomeTypes(vec![(
                ZomeIndex(0),
                (0..LinkTypes::len()).map(LinkType).collect(),
            )]),
        },
    }
}

pub fn agent(seed: u8) -> AgentPubKey {
    AgentPubKey::from_raw_36(vec![seed; 36])
}

pub fn record_of(author: &AgentPubKey, data: ActionData) -> Record {
    let action = Action {
        header: ActionHeader {
            author: author.clone(),
            timestamp: Timestamp::from_micros(0),
            action_seq: 3,
            prev_action: Some(ActionHash::from_raw_36(vec![9; 36])),
        },
        data,
    };
    Record::new(
        SignedHashed::with_presigned(ActionHashed::from_content_sync(action), Signature([0; 64])),
        RecordEntry::NA,
    )
}

pub fn parked_link_record(author: &AgentPubKey, parked: &ParkedLinkType) -> Record {
    parked_link_record_on(
        author,
        ActionHash::from_raw_36(vec![1; 36]),
        agent(2),
        parked,
    )
}

pub fn parked_link_record_on(
    author: &AgentPubKey,
    ea_id: ActionHash,
    executor: AgentPubKey,
    parked: &ParkedLinkType,
) -> Record {
    let link_type = LinkTypes::iter()
        .position(|link_type| link_type == parked.link_type())
        .expect("a parked link's type is a LinkTypes variant");
    record_of(
        author,
        ActionData::CreateLink(CreateLinkData {
            base_address: ea_id.into(),
            target_address: executor.into(),
            zome_index: ZomeIndex(0),
            link_type: LinkType(link_type as u8),
            tag: parked.link_tag().expect("encode tag"),
        }),
    )
}

/// A signature only `signer` makes over `data`, which a host set up by
/// [`host_with_warrants`] accepts.
pub fn sign(signer: &AgentPubKey, data: &(impl serde::Serialize + std::fmt::Debug)) -> Signature {
    signature_over(
        signer,
        &holochain_serialized_bytes::encode(data).expect("encode signed data"),
    )
}

fn signature_over(signer: &AgentPubKey, bytes: &[u8]) -> Signature {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut signature = [0; 64];
    for (lane, chunk) in signature.chunks_mut(8).enumerate() {
        let mut hasher = DefaultHasher::new();
        (lane, signer, bytes).hash(&mut hasher);
        chunk.copy_from_slice(&hasher.finish().to_le_bytes());
    }
    Signature(signature)
}

/// `author`'s action at seq 4 on top of `prev`, signed by `signer`. `nonce`
/// sets two such actions apart.
pub fn signed_action(
    author: &AgentPubKey,
    signer: &AgentPubKey,
    prev: Option<u8>,
    nonce: i64,
) -> SignedActionHashed {
    signed_action_at(author, signer, prev, 4, nonce)
}

pub fn signed_action_at(
    author: &AgentPubKey,
    signer: &AgentPubKey,
    prev: Option<u8>,
    seq: u32,
    nonce: i64,
) -> SignedActionHashed {
    let action = Action {
        header: ActionHeader {
            author: author.clone(),
            timestamp: Timestamp::from_micros(nonce),
            action_seq: seq,
            prev_action: prev.map(|prev| ActionHash::from_raw_36(vec![prev; 36])),
        },
        data: ActionData::CreateLink(CreateLinkData {
            base_address: author.clone().into(),
            target_address: author.clone().into(),
            zome_index: ZomeIndex(0),
            link_type: LinkType(0),
            tag: LinkTag::new(nonce.to_le_bytes()),
        }),
    };
    signed(signer, action)
}

pub fn signed(signer: &AgentPubKey, action: Action) -> SignedActionHashed {
    let signature = sign(signer, &action);
    SignedActionHashed::with_presigned(ActionHashed::from_content_sync(action), signature)
}

pub fn warrant(warrantee: &AgentPubKey, proof: ChainIntegrityWarrant) -> SignedWarrant {
    Signed::new(
        Warrant::new(
            WarrantProof::ChainIntegrity(proof),
            agent(9),
            Timestamp::from_micros(0),
            warrantee.clone(),
        ),
        Signature([0; 64]),
    )
}

pub fn fork_warrant(warrantee: &AgentPubKey, pair: &[SignedActionHashed; 2]) -> SignedWarrant {
    fork_warrant_naming(warrantee, warrantee, 4, pair)
}

pub fn fork_warrant_naming(
    warrantee: &AgentPubKey,
    chain_author: &AgentPubKey,
    seq: u32,
    pair: &[SignedActionHashed; 2],
) -> SignedWarrant {
    let named = |action: &SignedActionHashed| (action.as_hash().clone(), action.signature.clone());
    warrant(
        warrantee,
        ChainIntegrityWarrant::ChainFork {
            chain_author: chain_author.clone(),
            action_pair: (named(&pair[0]), named(&pair[1])),
            seq,
        },
    )
}

/// The two actions of a real fork by `forker`, and the warrant that names them.
pub fn proven_fork(forker: &AgentPubKey) -> (SignedWarrant, [SignedActionHashed; 2]) {
    let pair = [
        signed_action(forker, forker, Some(3), 1),
        signed_action(forker, forker, Some(3), 2),
    ];
    (fork_warrant(forker, &pair), pair)
}

/// A host that answers each agent's activity with the warrants `held` names for
/// it, holds `actions`, and accepts only signatures [`sign`] made. Without
/// `network`, a network read fails as an unreachable one does, and only the
/// local read answers.
pub fn host_with_warrants(
    mock: &mut MockHdkT,
    held: Vec<(AgentPubKey, SignedWarrant)>,
    actions: Vec<SignedActionHashed>,
    network: bool,
) {
    mock.expect_get_agent_activity().returning(move |input| {
        if !network && input.get_options.strategy() == GetStrategy::Network {
            return Err(wasm_error!(WasmErrorInner::Host("unreachable".into())));
        }
        Ok(AgentActivityStatus {
            valid_activity: vec![],
            rejected_activity: vec![],
            status: ChainStatus::Empty,
            highest_observed: None,
            warrants: held
                .iter()
                .filter(|(agent, _)| *agent == input.agent_pubkey)
                .map(|(_, warrant)| warrant.clone())
                .collect(),
        })
    });
    host_holding_actions(mock, actions);
}

/// A host that holds `actions` and accepts only signatures [`sign`] made.
pub fn host_holding_actions(mock: &mut MockHdkT, actions: Vec<SignedActionHashed>) {
    mock.expect_must_get_action().returning(move |input| {
        actions
            .iter()
            .find(|action| *action.as_hash() == input.0)
            .cloned()
            .ok_or_else(|| wasm_error!(WasmErrorInner::Host("not held".into())))
    });
    accepting_test_signatures(mock);
}

/// A host that accepts only signatures [`sign`] made.
pub fn accepting_test_signatures(mock: &mut MockHdkT) {
    mock.expect_verify_signature()
        .returning(|input| Ok(input.signature == signature_over(&input.key, &input.data)));
}

pub fn host_with_forker(mock: &mut MockHdkT, forker: &AgentPubKey) {
    let (warrant, pair) = proven_fork(forker);
    host_with_warrants(mock, vec![(forker.clone(), warrant)], pair.to_vec(), true);
}
