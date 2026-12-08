use crate::migration::open::opening_summary;
use hdk::prelude::*;
use transactor_integrity::prelude::{migration::OpeningStateSummary, *};

pub trait LedgerCoordinatorFn: Sized {
    /// The ledger this agent is on now, and the update the state would make to it.
    fn coordinate_update_ledger(
        handle: &TxStateManager,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
    ) -> ExternResult<(Self, LedgerUpdateInput)>;
    fn my_state() -> ExternResult<Self>;
    fn open_and_close_state() -> ExternResult<(Self, Option<OpeningStateSummary>)>;
}

impl LedgerCoordinatorFn for Ledger {
    fn coordinate_update_ledger(
        handle: &TxStateManager,
        lane_definitions: &[ActionHash],
        global_definition: &GlobalDefinitionExt,
    ) -> ExternResult<(Self, LedgerUpdateInput)> {
        let current_ledger = Self::my_state()?;
        let me = agent_info()?.agent_initial_pubkey;
        let update = handle.update_ledger(
            me,
            &current_ledger,
            lane_definitions,
            &global_definition.clone(),
        )?;
        Ok((current_ledger, update))
    }
    fn my_state() -> ExternResult<Self> {
        Ledger::on_chain(&mut ChainWalk::own()?)
    }

    fn open_and_close_state() -> ExternResult<(Self, Option<OpeningStateSummary>)> {
        Ok((Self::my_state()?, opening_summary()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::agent;
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use rave_engine::test_support::chain::{serve_own_chain, serve_own_chain_mid_call, TestChain};

    fn holding(balance: &str) -> Ledger {
        Ledger::new(vec![(0, balance)], vec![], vec![], vec![])
    }

    /// A chain of `history` old actions, then a proposal leaving [`holding`] 5,
    /// then three actions carrying no ledger.
    fn chain_after(history: usize) -> TestChain {
        let mut chain = TestChain::new(agent(1));
        chain.fill(history, Timestamp::from_micros(1));
        let proposal = Proposal {
            proposed_amount: UnitMap::new(),
            counterparty: agent(2),
            payload: Payload::None,
            timestamp: Timestamp::from_micros(2),
            previous_proposal_hash: None,
            ledger: holding("5"),
            fee: UnitMap::new(),
            global_definition: ActionHash::from_raw_36(vec![3; 36]),
            lane_definitions: vec![],
        };
        chain.push_entry::<Proposal>(
            Timestamp::from_micros(2),
            Entry::try_from(proposal).expect("encode the proposal"),
        );
        chain.fill(3, Timestamp::from_micros(3));
        chain
    }

    fn my_state_after(history: usize) -> (Ledger, (usize, usize)) {
        let mut mock = MockHdkT::new();
        let reads = serve_own_chain(&mut mock, chain_after(history));
        set_hdk(mock);
        (Ledger::my_state().expect("the ledger"), reads.queries())
    }

    /// Both histories fill the walk's first read, so a read that grew with the
    /// chain would read more records for the longer one.
    #[test]
    fn a_write_reads_its_ledger_in_as_many_queries_however_long_the_chain() {
        let short = my_state_after(100);
        let long = my_state_after(10_000);
        assert_eq!(short.0, holding("5"));
        assert_eq!(short, long);
        assert_eq!(short.1, (2, 65), "one batch of actions, and the carrier");
    }

    #[test]
    fn a_write_reads_the_ledger_its_own_call_wrote() {
        let mut mock = MockHdkT::new();
        serve_own_chain_mid_call(&mut mock, chain_after(100), 4);
        set_hdk(mock);
        assert_eq!(Ledger::my_state().expect("the ledger"), holding("5"));
    }

    #[test]
    fn a_chain_with_no_carrier_has_the_empty_ledger() {
        let mut chain = TestChain::new(agent(1));
        chain.fill(70, Timestamp::from_micros(1));
        let mut mock = MockHdkT::new();
        serve_own_chain(&mut mock, chain);
        set_hdk(mock);
        assert_eq!(Ledger::my_state().expect("the ledger"), Ledger::empty());
    }
}
