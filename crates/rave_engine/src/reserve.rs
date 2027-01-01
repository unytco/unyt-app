use crate::types::UnitMap;
use serde::{Deserialize, Serialize};
use zfuel::fuel::ZFuel;

#[cfg(any(test, feature = "hot-exit"))]
mod hot_exit;
#[cfg(any(test, feature = "hot-exit"))]
pub use hot_exit::*;

/// A credit limit adjustment's Fixed `reserve_units`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ReserveUnits {
    /// The unit a swap in pays and a swap out receives.
    pub debit_unit_index: String,
    /// The unit a swap in receives and a swap out pays.
    pub credit_unit_index: String,
}

impl ReserveUnits {
    pub fn accepts(&self, amount: &UnitMap) -> bool {
        swapped(amount, &self.debit_unit_index, &self.credit_unit_index).is_some()
    }
}

fn swapped(amount: &UnitMap, paid: &str, received: &str) -> Option<ZFuel> {
    let (Some(payment), Some(receipt)) = (amount.get(paid), amount.get(received)) else {
        return None;
    };
    (amount.get_unit_indexes().len() == 2
        && payment < ZFuel::zero()
        && (-payment).is_ok_and(|paid| paid == receipt))
    .then_some(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ledger::update_ledger_fee_tests::{
        commitment_wrapper, counterparty, hash, network, spender,
    };
    use crate::types::{
        CommitmentInput, Ledger, PermissionSpace, TagFilter, Transaction, TxStateManager, CH,
    };
    use hdi::prelude::{ActionHashB64, AgentPubKey, AgentPubKeyB64};
    use serde_json::json;
    use std::str::FromStr;

    fn hot_for_hf() -> ReserveUnits {
        ReserveUnits {
            debit_unit_index: "1".to_string(),
            credit_unit_index: "0".to_string(),
        }
    }

    fn units(amounts: serde_json::Value) -> UnitMap {
        UnitMap::try_from(amounts).expect("a unit map")
    }

    fn swap(amounts: serde_json::Value) -> bool {
        hot_for_hf().accepts(&units(amounts))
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
    fn a_swap_in_any_other_direction_is_refused_and_only_its_reverse_swaps_out() {
        assert!(!swap(json!({ "1": "5", "0": "-5" })));
        assert!(!swap(json!({ "1": "-5", "0": "-5" })));
        assert!(!swap(json!({ "1": "5", "0": "5" })));

        let swapping_out = |amounts| hot_for_hf().swaps_out(&units(amounts));
        assert_eq!(swapping_out(json!({ "1": "5", "0": "-5" })), Some(hf("5")));
        assert_eq!(swapping_out(json!({ "1": "-5", "0": "5" })), None);
        assert_eq!(swapping_out(json!({ "1": "5", "0": "-5", "2": "0" })), None);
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

    fn hf(amount: &str) -> ZFuel {
        ZFuel::from_str(amount).unwrap()
    }

    fn receipt(agreement: u8, amounts: serde_json::Value) -> Counted {
        Counted::RunReceipt {
            agreement: hash(agreement),
            funders: vec![counterparty()],
            amount: units(amounts),
        }
    }

    fn committed(id: u8, to: &AgentPubKey, amounts: serde_json::Value) -> Counted {
        Counted::Commitment {
            id: hash(id),
            counterparty: to.clone(),
            amount: units(amounts),
        }
    }

    fn listing(agreements: &[u8]) -> ApprovedList {
        ApprovedList {
            agreements: agreements.iter().map(|seed| hash(*seed).into()).collect(),
        }
    }

    #[test]
    fn the_approved_list_is_a_global_blob_agreements_read_and_the_progenitors_newest_version_reads_back(
    ) {
        use crate::types::entries::DataBlobExt;
        use hdi::prelude::Timestamp;

        let blob = listing(&[1, 2]).blob().unwrap();
        assert_eq!(blob.tags, vec![TagFilter::System("hot-exit".to_string())]);
        assert_eq!(blob.permissions, PermissionSpace::Global(None));
        assert_eq!(blob.doc_def_hash, None);
        assert_eq!(
            crate::types::bounded_value::from_msgpack(&blob.data).unwrap(),
            json!({ "agreements": [
                ActionHashB64::from(hash(1)).to_string(),
                ActionHashB64::from(hash(2)).to_string(),
            ] })
        );

        let progenitor = AgentPubKeyB64::from(spender());
        let version = |id: u8, at: i64, author: &AgentPubKeyB64, list: &ApprovedList| {
            DataBlobExt::from(
                list.blob().unwrap(),
                hash(id),
                Timestamp::from_micros(at),
                author.clone(),
            )
        };
        let other = AgentPubKeyB64::from(counterparty());
        let found = vec![
            vec![
                version(10, 1, &progenitor, &listing(&[1])),
                version(11, 3, &progenitor, &listing(&[1, 2])),
            ],
            vec![version(12, 5, &other, &listing(&[3]))],
        ];
        assert_eq!(
            ApprovedList::newest(found, &progenitor).unwrap(),
            Some((hash(11).into(), listing(&[1, 2])))
        );
        assert_eq!(ApprovedList::newest(vec![], &progenitor).unwrap(), None);
    }

    #[test]
    fn the_allowance_is_what_listed_runs_paid_from_funding_of_others_less_the_swap_outs_to_the_reserver_not_reclaimed_never_below_zero(
    ) {
        let host = AgentPubKey::from_raw_32(vec![1; 32]);
        let reserver = spender();
        let allowed = |chain: &[Counted]| {
            allowance(&hot_for_hf(), &host, &reserver, &listing(&[1]), chain).expect("exact sums")
        };
        let chain = [
            receipt(1, json!({ "0": "7.5", "2": "4" })),
            receipt(1, json!({ "0": "-2" })),
            receipt(2, json!({ "0": "100" })),
            receipt(1, json!({ "0": "0.5" })),
            Counted::RunReceipt {
                agreement: hash(1),
                funders: vec![counterparty(), host.clone()],
                amount: units(json!({ "0": "50" })),
            },
            committed(10, &reserver, json!({ "0": "-3", "1": "3" })),
            committed(11, &reserver, json!({ "0": "-1", "1": "1" })),
            Counted::Reclaim {
                commitment: hash(11),
            },
            committed(12, &counterparty(), json!({ "0": "-2", "1": "2" })),
            committed(13, &reserver, json!({ "0": "-2", "1": "3" })),
            committed(14, &reserver, json!({ "1": "-2", "0": "2" })),
        ];
        assert_eq!(
            allowed(&chain),
            Allowance {
                collected: hf("8"),
                swapped: hf("3"),
                swappable: hf("5"),
            }
        );
        let swapped_more = [
            receipt(1, json!({ "0": "2" })),
            committed(10, &reserver, json!({ "0": "-3", "1": "3" })),
        ];
        assert_eq!(allowed(&swapped_more).swappable, ZFuel::zero());
    }
}
