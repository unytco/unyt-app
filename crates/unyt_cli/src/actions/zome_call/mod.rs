pub mod active_agreements;
pub mod bridging;
pub mod collect_fees;
pub mod global;
pub mod hot_exit;
pub mod lane;
pub mod recovery;
pub mod reserver;
pub mod smart_agreement;
pub mod voucher_payer;

use crate::{ALLIANCE, TRANSACTOR};
use anyhow::Result;
use ham::Ham;
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::fmt::Debug;

/// This mainly exists so that tests can mock it instead of a real Holochain conductor.
trait Transactor {
    async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
    where
        I: Serialize + Debug,
        O: DeserializeOwned;
}

impl Transactor for Ham {
    async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
    where
        I: Serialize + Debug,
        O: DeserializeOwned,
    {
        self.call_zome(ALLIANCE, TRANSACTOR, fn_name, input).await
    }
}
