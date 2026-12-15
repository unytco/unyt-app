use super::Transactor;
use crate::{CommonOpts, HotExitCmd};
use anyhow::{Context, Result};
use ham::Ham;
use holochain_types::dna::{ActionHash, ActionHashB64, AgentPubKeyB64};
use holochain_types::prelude::SignedActionHashed;
use rave_engine::reserve::ApprovedList;
use rave_engine::types::entries::{
    DataBlobExt, GlobalDefinitionExt, SmartAgreementExt, UpdateDataBlobInput,
};
use rave_engine::types::ZomeFnInput;
use serde::Serialize;

pub async fn hot_exit(value: CommonOpts, cmd: HotExitCmd) -> Result<()> {
    let agent = Ham::connect(value.ham_config()?).await?;
    let left = run(&agent, cmd).await?;
    println!("{}", serde_json::to_string(&left)?);
    Ok(())
}

#[derive(Debug, Default, PartialEq, Serialize)]
struct Listed {
    id: Option<ActionHashB64>,
    #[serde(flatten)]
    list: ApprovedList,
}

async fn run(agent: &impl Transactor, cmd: HotExitCmd) -> Result<Listed> {
    if let HotExitCmd::Add { agreement } = &cmd {
        let _: SmartAgreementExt = agent
            .call("get_smart_agreement", ActionHash::from(agreement.clone()))
            .await
            .with_context(|| format!("Looking up agreement {agreement}"))?;
    }
    let mut listed = newest_list(agent).await?;
    let changed = match cmd {
        HotExitCmd::List => false,
        HotExitCmd::Add { agreement } => adding(&mut listed.list, agreement),
        HotExitCmd::Remove { agreement } => removing(&mut listed.list, &agreement),
    };
    if changed {
        listed.id = Some(write(agent, &listed).await?);
    }
    Ok(listed)
}

async fn newest_list(agent: &impl Transactor) -> Result<Listed> {
    let global: GlobalDefinitionExt = agent.call("get_current_global_definition", ()).await?;
    let written: SignedActionHashed = agent
        .call("hdk_must_get_action", ActionHash::from(global.id))
        .await?;
    let progenitor = AgentPubKeyB64::from(written.action().author().clone());
    let found: Vec<Vec<DataBlobExt>> = agent
        .call(
            "search_data_blob",
            ZomeFnInput::new(ApprovedList::tag(), None),
        )
        .await?;
    let newest = ApprovedList::newest(found, &progenitor)
        .context("The newest HOT exit list does not read")?;
    Ok(newest
        .map(|(id, list)| Listed { id: Some(id), list })
        .unwrap_or_default())
}

fn adding(list: &mut ApprovedList, agreement: ActionHashB64) -> bool {
    let unlisted = !list.agreements.contains(&agreement);
    if unlisted {
        list.agreements.push(agreement);
    }
    unlisted
}

fn removing(list: &mut ApprovedList, agreement: &ActionHashB64) -> bool {
    let listed = list.agreements.len();
    list.agreements.retain(|kept| kept != agreement);
    list.agreements.len() < listed
}

async fn write(agent: &impl Transactor, listed: &Listed) -> Result<ActionHashB64> {
    let blob = listed.list.blob()?;
    match &listed.id {
        None => agent.call("create_data_blob", blob).await,
        Some(previous) => {
            agent
                .call(
                    "update_data_blob",
                    UpdateDataBlobInput {
                        previous_data_blob_hash: previous.clone().into(),
                        updated_data_blob: blob,
                    },
                )
                .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::extend_windows::tests::global;
    use crate::predecessor_agreements::tests::hot_bridge;
    use holochain_types::dna::AgentPubKey;
    use holochain_types::prelude::{ExternIO, Timestamp};
    use rave_engine::test_support::chain::TestChain;
    use rave_engine::types::entries::DataBlob;
    use serde::de::DeserializeOwned;
    use serde_json::json;
    use std::cell::RefCell;
    use std::fmt::Debug;

    const PROGENITOR: u8 = 1;
    const KNOWN: u8 = 50;

    fn hash(seed: u8) -> ActionHashB64 {
        ActionHash::from_raw_32(vec![seed; 32]).into()
    }

    fn agent(seed: u8) -> AgentPubKeyB64 {
        AgentPubKey::from_raw_32(vec![seed; 32]).into()
    }

    fn list(agreements: &[u8]) -> ApprovedList {
        ApprovedList {
            agreements: agreements.iter().map(|seed| hash(*seed)).collect(),
        }
    }

    fn version(id: u8, author: u8, micros: i64, agreements: &[u8]) -> DataBlobExt {
        DataBlobExt::from(
            list(agreements).blob().unwrap(),
            hash(id).into(),
            Timestamp::from_micros(micros),
            agent(author),
        )
    }

    struct Network {
        versions: Vec<DataBlobExt>,
        written: RefCell<Vec<(&'static str, Option<ActionHash>, ApprovedList)>>,
    }

    impl Transactor for Network {
        async fn call<I, O>(&self, fn_name: &str, input: I) -> Result<O>
        where
            I: Serialize + Debug,
            O: DeserializeOwned,
        {
            let input = ExternIO::encode(input)?;
            let wrote = |call, previous, blob: DataBlob| -> Result<ExternIO> {
                let list = ApprovedList::read(&blob)?;
                self.written.borrow_mut().push((call, previous, list));
                Ok(ExternIO::encode(hash(90))?)
            };
            let output = match fn_name {
                "get_smart_agreement" => {
                    let asked: ActionHash = input.decode()?;
                    anyhow::ensure!(asked == hash(KNOWN).into(), "no agreement at {asked}");
                    ExternIO::encode(hot_bridge(asked.into()))?
                }
                "get_current_global_definition" => {
                    ExternIO::encode(global(Timestamp::from_micros(0), Timestamp::from_micros(1)))?
                }
                "hdk_must_get_action" => {
                    let written = TestChain::new(agent(PROGENITOR).into());
                    ExternIO::encode(written.top().signed_action())?
                }
                "search_data_blob" => ExternIO::encode(vec![self.versions.clone()])?,
                "create_data_blob" => wrote("create", None, input.decode()?)?,
                "update_data_blob" => {
                    let update: UpdateDataBlobInput = input.decode()?;
                    let previous = Some(update.previous_data_blob_hash);
                    wrote("update", previous, update.updated_data_blob)?
                }
                other => panic!("{other} is not served"),
            };
            Ok(rmp_serde::from_slice(&output.0)?)
        }
    }

    fn add(agreement: u8) -> HotExitCmd {
        HotExitCmd::Add {
            agreement: hash(agreement),
        }
    }

    #[tokio::test]
    async fn add_and_remove_write_over_the_progenitors_newest_version_list_writes_nothing_and_add_refuses_an_unknown_agreement(
    ) {
        let network = |versions| Network {
            versions,
            written: RefCell::default(),
        };
        let written = |agreements| Listed {
            id: Some(hash(90)),
            list: list(agreements),
        };

        let empty = network(vec![]);
        assert_eq!(
            run(&empty, HotExitCmd::List).await.unwrap(),
            Listed::default()
        );
        assert!(run(&empty, add(9)).await.is_err());
        assert_eq!(run(&empty, add(KNOWN)).await.unwrap(), written(&[KNOWN]));
        assert_eq!(empty.written.take(), vec![("create", None, list(&[KNOWN]))]);

        let listed = network(vec![
            version(10, PROGENITOR, 1, &[]),
            version(11, PROGENITOR, 2, &[40]),
            version(12, 7, 3, &[41]),
        ]);
        assert_eq!(
            run(&listed, add(KNOWN)).await.unwrap(),
            written(&[40, KNOWN])
        );
        assert_eq!(
            listed.written.take(),
            vec![("update", Some(hash(11).into()), list(&[40, KNOWN]))]
        );
        let remove = HotExitCmd::Remove {
            agreement: hash(40),
        };
        assert_eq!(run(&listed, remove).await.unwrap(), written(&[]));
        assert_eq!(
            listed.written.take(),
            vec![("update", Some(hash(11).into()), list(&[]))]
        );
    }

    #[test]
    fn add_appends_a_hash_not_listed_and_leaves_a_listed_one() {
        let mut kept = list(&[1]);
        assert!(adding(&mut kept, hash(2)));
        assert!(!adding(&mut kept, hash(2)));
        assert_eq!(kept, list(&[1, 2]));
    }

    #[test]
    fn remove_drops_a_listed_hash_and_leaves_an_unlisted_one() {
        let mut kept = list(&[1, 2]);
        assert!(removing(&mut kept, &hash(1)));
        assert!(!removing(&mut kept, &hash(1)));
        assert_eq!(kept, list(&[2]));
    }

    #[test]
    fn a_list_prints_its_version_and_agreements_and_no_list_prints_none() {
        let listed = Listed {
            id: Some(hash(10)),
            list: list(&[1]),
        };
        assert_eq!(
            serde_json::to_value(listed).unwrap(),
            json!({ "id": hash(10).to_string(), "agreements": [hash(1).to_string()] })
        );
        assert_eq!(
            serde_json::to_value(Listed::default()).unwrap(),
            json!({ "id": null, "agreements": [] })
        );
    }
}
