use hdi::prelude::*;
use hdk::prelude::*;

use crate::types::entries::global::lanes::lane_definition::LaneDefinitionExt;
use crate::types::entries::smart_agreement::SmartAgreementWithVersion;
use crate::types::entries::{CodeTemplateExt, SmartAgreementExt};

use super::transaction::Transaction;

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct GetSmartAgreementsWithVersionsInput {
    pub folder: String,
    #[serde(default)]
    pub get_strategy: Option<GetStrategy>,
}

/// Options for `get_agreement_bundle`. `include_raves`/`include_template` default to `true`
/// for the agreement-detail page; a caller can set either to `false` to skip the cost.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetAgreementBundleOptions {
    /// Any version in the chain — the extern resolves it to the full version chain.
    pub agreement_hash: ActionHash,
    #[serde(default = "default_true")]
    pub include_raves: bool,
    #[serde(default = "default_true")]
    pub include_template: bool,
    #[serde(default)]
    pub get_strategy: Option<GetStrategy>,
}

fn default_true() -> bool {
    true
}

/// One-shot bundle for `get_agreement_bundle`, gathering what `/agreements/[id]` otherwise
/// fans out 5–10 zome calls to fetch. `versions`/`template_versions` exclude the head; `raves`
/// is the union across the head and every other version, deduplicated by `Transaction.id`.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct SmartAgreementBundle {
    pub agreement: Option<SmartAgreementExt>,
    pub versions: Vec<SmartAgreementExt>,
    pub raves: Vec<Transaction>,
    pub template: Option<CodeTemplateExt>,
    pub template_versions: Vec<CodeTemplateExt>,
}

/// One-shot bundle for `/projects/[id]`: lane definition plus every referenced
/// agreement with its version chain (N1).
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ProjectBundle {
    pub lane: LaneDefinitionExt,
    pub agreements: Vec<SmartAgreementWithVersion>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetProjectBundleOptions {
    pub lane_id: ActionHash,
    #[serde(default)]
    pub get_strategy: Option<GetStrategy>,
}
