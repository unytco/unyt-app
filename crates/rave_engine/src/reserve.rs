use crate::types::UnitMap;
use serde::{Deserialize, Serialize};
use zfuel::fuel::ZFuel;

/// A credit limit adjustment's Fixed `reserve_units`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ReserveUnits {
    /// Paid by the committing agent.
    pub debit_unit_index: String,
    /// Received by the committing agent.
    pub credit_unit_index: String,
}

impl ReserveUnits {
    pub fn accepts(&self, amount: &UnitMap) -> bool {
        let (Some(debit), Some(credit)) = (
            amount.get(&self.debit_unit_index),
            amount.get(&self.credit_unit_index),
        ) else {
            return false;
        };
        amount.get_unit_indexes().len() == 2
            && debit < ZFuel::zero()
            && (-debit).is_ok_and(|paid| paid == credit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ledger::update_ledger_fee_tests::{
        commitment_wrapper, counterparty, hash, network, spender,
    };
    use crate::types::{CommitmentInput, Ledger, Transaction, TxStateManager, CH};
    use hdi::prelude::AgentPubKeyB64;
    use serde_json::json;

    fn hot_for_hf() -> ReserveUnits {
        ReserveUnits {
            debit_unit_index: "1".to_string(),
            credit_unit_index: "0".to_string(),
        }
    }

    fn swap(amounts: serde_json::Value) -> bool {
        hot_for_hf().accepts(&UnitMap::try_from(amounts).expect("a unit map"))
    }

    #[test]
    fn the_swap_the_ui_sends_is_accepted() {
        assert!(swap(json!({ "1": "-5", "0": "5" })));
    }

    #[test]
    fn a_swap_compares_amounts_at_any_precision() {
        assert!(swap(json!({ "1": "-5.00", "0": "5" })));
        assert!(!swap(json!({ "1": "-5.000001", "0": "5" })));
    }

    #[test]
    fn a_swap_in_any_other_direction_is_refused() {
        assert!(!swap(json!({ "1": "5", "0": "-5" })));
        assert!(!swap(json!({ "1": "-5", "0": "-5" })));
        assert!(!swap(json!({ "1": "5", "0": "5" })));
    }

    #[test]
    fn a_swap_missing_either_unit_is_refused() {
        assert!(!swap(json!({ "1": "-5" })));
        assert!(!swap(json!({ "0": "5" })));
        assert!(!swap(json!({ "1": "-5", "2": "5" })));
    }

    #[test]
    fn a_swap_naming_a_third_unit_is_refused() {
        assert!(!swap(json!({ "1": "-5", "0": "5", "2": "3" })));
        assert!(!swap(json!({ "1": "-5", "0": "5", "2": "0" })));
    }

    #[test]
    fn a_swap_of_unequal_amounts_is_refused() {
        assert!(!swap(json!({ "1": "-5", "0": "6" })));
        assert!(!swap(json!({ "1": "-6", "0": "5" })));
    }

    #[test]
    fn a_swap_of_nothing_is_refused() {
        assert!(!swap(json!({ "1": "0", "0": "0" })));
    }

    #[test]
    fn the_reserver_reads_the_ui_swap_as_its_author_wrote_it() {
        let author = counterparty();
        let reserver = spender();
        let gd = network();
        let sent: CommitmentInput = serde_json::from_value(json!({
            "counterparty": AgentPubKeyB64::from(reserver),
            "amount": { "1": "-5", "0": "5" },
            "note": null,
        }))
        .expect("a create_commitment payload shaped like the UI's swap");

        let committed = TxStateManager::Commitment(CH::DirectCommitment(sent.amount))
            .update_ledger(author.clone(), &Ledger::empty(), &[], &gd)
            .expect("the author prices the commitment")
            .amount;
        let seen = Transaction::from_commitment(
            hash(161).into(),
            author.into(),
            &commitment_wrapper(committed).data,
        )
        .expect("get_actionable_commitments loads it")
        .amount;

        assert_eq!(seen, UnitMap::from(vec![(1, "-5"), (0, "5")]));
        assert!(hot_for_hf().accepts(&seen));
    }
}
