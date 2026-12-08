use super::hdi_call::*;
use crate::rhai_engine::host_calls;
use crate::types::entries::CodeTemplate;
use crate::utils::deterministic_error;
use hdi::prelude::*;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct InputRules(pub Vec<DataFetchInstruction>);

/// The rule an accumulating agreement reads its running total through.
const PREVIOUS_EXECUTION: &str = "previous_execution";

impl InputRules {
    pub fn get_keys(&self) -> Result<Vec<String>, String> {
        let keys = self
            .0
            .iter()
            .map(|instruction| instruction.name.clone())
            .collect();
        Ok(keys)
    }

    /// Only an agreement that reads its own previous execution can be pointed at a
    /// predecessor's carried state.
    pub fn reads_previous_execution(&self) -> bool {
        self.0.iter().any(|rule| rule.name == PREVIOUS_EXECUTION)
    }

    /// Point every `previous_execution` rule at `predecessor`'s migrated
    /// carry-forward instead of at this chain's own history.
    #[must_use = "false means nothing was pointed, and a caller that ignores it \
                  reports a carry that never happened"]
    pub fn pull_previous_execution_from(&mut self, predecessor: &ActionHash) -> bool {
        let mut pointed = false;
        for rule in self.0.iter_mut() {
            if rule.name == PREVIOUS_EXECUTION {
                rule.instruction =
                    Instruction::Custom(CustomQuery::GetCarryForward(Some(predecessor.clone())));
                pointed = true;
            }
        }
        pointed
    }

    /// Refuses, by name, the first `Query` rule past its bounds.
    pub fn check_query_bounds(&self) -> ExternResult<()> {
        for rule in &self.0 {
            if let Instruction::Query(call) = &rule.instruction {
                if let Some(reason) = call.exceeds_bounds() {
                    return Err(deterministic_error!("Query input {} {reason}", rule.name));
                }
            }
        }
        Ok(())
    }

    /// Every `Query` input, as the executor reads it.
    pub fn query_inputs_in_coordinator(&self) -> ExternResult<BTreeMap<String, Value>> {
        self.query_inputs(None, |_| true)
    }

    /// The `Query` inputs `wanted` names, as a validator judging `action` reads
    /// them.
    pub fn query_inputs_in_integrity(
        &self,
        action: &Action,
        wanted: impl Fn(&str) -> bool,
    ) -> ExternResult<BTreeMap<String, Value>> {
        self.query_inputs(Some(action), wanted)
    }

    /// One budget for every rule, not one each: an author may repeat a rule as
    /// often as they like.
    fn query_inputs(
        &self,
        action: Option<&Action>,
        wanted: impl Fn(&str) -> bool,
    ) -> ExternResult<BTreeMap<String, Value>> {
        host_calls::budgeted(|| {
            let mut read = BTreeMap::new();
            for rule in &self.0 {
                if let Instruction::Query(call) = &rule.instruction {
                    if wanted(&rule.name) {
                        read.insert(rule.name.clone(), call.collect(action)?);
                    }
                }
            }
            Ok(read)
        })
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct DataFetchInstruction {
    pub name: String, // E.g., "list_of_fruits" or "excluded_agent"
    pub instruction: Instruction,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum Instruction {
    Fixed(
        #[serde(deserialize_with = "crate::types::bounded_value::deserialize")] serde_json::Value,
    ),
    ExecutorProvided, // this is here the executor is expected to provide the value
    Query(HdiCall),
    Custom(CustomQuery),
    ProvidedBy(ProvidedBy), // This needs to be a role name that is defined in the SmartAgreement
    /// The executor passes an object from a link's action hash to that link's value, and the
    /// RAVE records the value of each link it consumes as a list of `{ data, link_hash }`.
    ExecutorProvidedPerLink,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub struct ProvidedBy(pub String);
impl ProvidedBy {
    pub fn ct_role_id(&self) -> String {
        self.0.clone()
    }
    pub fn consumed_link(&self, ct: &CodeTemplate) -> bool {
        // get CT and check the role_id
        let role_id = self.ct_role_id();
        ct.expected_consumed_link(&role_id)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum CustomQuery {
    // Exempt from re-derivation, for the reason at its arm in `custom_input.rs`.
    GetExecutorsParkedSpend,
    // This get the credit adjustment RAVE that was executed if you are a bridging agent
    GetCreditAdjustment,
    // This get the previous execution of the RAVE
    GetPreviousExecution,
    // Like GetPreviousExecution, but on a freshly migrated chain (no local RAVE
    // yet) it falls back to the migrated carry-forward of a predecessor agreement
    // recovered from the local OpeningStateSummary. The predecessor is optional:
    // `None` for a brand-new agreement with no old-DNA lineage (behaves exactly
    // like GetPreviousExecution); `Some(old_dna_agreement_hash)` for a migrated one.
    GetCarryForward(Option<ActionHash>),
    // // This get the previous spend txs This includes spends and parked spends of the agent
    // GetPreviousSpendTxs,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, SerializedBytes)]
pub enum ExecutorRules {
    AuthorizedExecutor(AgentPubKeyB64),
    Any,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn predecessor(seed: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![seed; 36])
    }

    fn rule(name: &str, instruction: Instruction) -> DataFetchInstruction {
        DataFetchInstruction {
            name: name.to_string(),
            instruction,
        }
    }

    #[test]
    fn reads_previous_execution_keys_on_the_rule_name() {
        assert!(InputRules(vec![rule(
            PREVIOUS_EXECUTION,
            Instruction::Custom(CustomQuery::GetPreviousExecution)
        )])
        .reads_previous_execution());
        assert!(
            !InputRules(vec![rule("receiver", Instruction::ExecutorProvided)])
                .reads_previous_execution()
        );
        assert!(!InputRules(vec![]).reads_previous_execution());
    }

    #[test]
    fn points_every_previous_execution_rule_and_leaves_the_rest() {
        let mut rules = InputRules(vec![
            rule("receiver", Instruction::ExecutorProvided),
            rule(
                PREVIOUS_EXECUTION,
                Instruction::Custom(CustomQuery::GetPreviousExecution),
            ),
            rule("cool_down_period", Instruction::Fixed(serde_json::json!(7))),
            // A template carrying the rule twice must not come away half pointed.
            rule(
                PREVIOUS_EXECUTION,
                Instruction::Custom(CustomQuery::GetCarryForward(None)),
            ),
        ]);

        assert!(rules.pull_previous_execution_from(&predecessor(3)));

        let pointed = Instruction::Custom(CustomQuery::GetCarryForward(Some(predecessor(3))));
        assert_eq!(rules.0[1].instruction, pointed);
        assert_eq!(rules.0[3].instruction, pointed);
        assert_eq!(rules.0[0].instruction, Instruction::ExecutorProvided);
        assert_eq!(
            rules.0[2].instruction,
            Instruction::Fixed(serde_json::json!(7))
        );
    }

    #[test]
    fn pointing_an_agreement_with_no_such_rule_changes_nothing() {
        let mut rules = InputRules(vec![rule("receiver", Instruction::ExecutorProvided)]);
        let before = rules.clone();

        assert!(!rules.pull_previous_execution_from(&predecessor(3)));
        assert_eq!(rules, before);
    }
}
