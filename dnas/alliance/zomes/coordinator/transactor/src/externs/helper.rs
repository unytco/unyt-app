use hdk::prelude::*;
use serde_json::Value;

#[hdk_extern]
pub fn check_agent_exists(agent: AgentPubKey) -> ExternResult<bool> {
    if hdi::prelude::must_get_entry(agent.to_owned().into()).is_ok() {
        Ok(true)
    } else {
        Ok(false)
    }
}

/// A JSON value has no binary type, so no caller can make the agent key sign an action.
#[hdk_extern]
pub fn sign(payload: Value) -> ExternResult<Signature> {
    let agent_info = agent_info()?;
    hdk::prelude::sign(agent_info.agent_initial_pubkey, payload)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GetInput {
    pub hash: AnyDhtHash,
    pub option: GetOptions,
}

#[hdk_extern]
pub fn hdk_get(input: GetInput) -> ExternResult<Option<Record>> {
    hdk::prelude::get(input.hash, input.option)
}

#[hdk_extern]
pub fn hdk_get_details(input: GetInput) -> ExternResult<Option<Details>> {
    hdk::prelude::get_details(input.hash, input.option)
}

#[hdk_extern]
pub fn hdk_must_get_entry(input: EntryHash) -> ExternResult<HoloHashed<Entry>> {
    hdk::prelude::must_get_entry(input)
}

#[hdk_extern]
pub fn hdk_must_get_action(input: ActionHash) -> ExternResult<SignedHashed<Action>> {
    hdk::prelude::must_get_action(input)
}

#[hdk_extern]
pub fn hdk_must_get_valid_record(input: ActionHash) -> ExternResult<Record> {
    hdk::prelude::must_get_valid_record(input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hdk::hdk::set_hdk;
    use hdk::prelude::MockHdkT;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    fn me() -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![2; 36])
    }

    /// `{ unytAgentKey, timestamp }` as `@msgpack/msgpack` encodes it, in the hosting view's zome
    /// call and in the log collector's check.
    fn hosting_request() -> Vec<u8> {
        let key = me().to_string();
        [
            &[0x82][..],
            &[0xac],
            b"unytAgentKey",
            &[0xd9, key.len() as u8],
            key.as_bytes(),
            &[0xa9],
            b"timestamp",
            &[0xcf],
            &1_790_000_000_000u64.to_be_bytes(),
        ]
        .concat()
    }

    #[test]
    fn sign_signs_the_msgpack_its_caller_sent() {
        let signed = Arc::new(Mutex::new(None));
        let captured = signed.clone();
        let mut mock = MockHdkT::new();
        mock.expect_agent_info().returning(|_| {
            Ok(AgentInfo::new(
                me(),
                (
                    ActionHash::from_raw_36(vec![3; 36]),
                    3,
                    Timestamp::from_micros(0),
                ),
            ))
        });
        mock.expect_sign().returning(move |input| {
            *captured.lock().unwrap() = Some((input.key, input.data.to_vec()));
            Ok(Signature([9; 64]))
        });
        set_hdk(mock);

        let payload: Value = holochain_serialized_bytes::decode(&hosting_request()).unwrap();

        assert_eq!(sign(payload).unwrap(), Signature([9; 64]));
        assert_eq!(
            signed.lock().unwrap().take(),
            Some((me(), hosting_request()))
        );
    }

    /// A signature over bytes the caller of the zome picks, an action's among them.
    const RAW_SIGNING: [&str; 4] = ["sign_raw", "Sign::new_raw", "Sign {", ".sign("];

    /// Every `.rs` file under `dir`, up to its test module, which ends the file.
    fn shipped_code(dir: &Path) -> Vec<(PathBuf, String)> {
        let mut files = Vec::new();
        for entry in std::fs::read_dir(dir).expect("read a source directory") {
            let path = entry.expect("read a directory entry").path();
            if path.is_dir() {
                files.extend(shipped_code(&path));
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                let mut code = std::fs::read_to_string(&path).expect("read a source file");
                if let Some(tests) = code.find("#[cfg(test)]\nmod tests {") {
                    code.truncate(tests);
                }
                files.push((path, code));
            }
        }
        files
    }

    #[test]
    fn nothing_the_zome_ships_signs_raw_bytes() {
        let coordinator = Path::new(env!("CARGO_MANIFEST_DIR"));
        // The zome's only crates that depend on `hdk`, and so the only ones that can sign.
        let crates = [
            shipped_code(&coordinator.join("src")),
            shipped_code(&coordinator.join("../../../../../crates/rave_engine/src")),
        ];
        assert!(crates.iter().all(|files| !files.is_empty()));
        assert!(crates[0].iter().any(|(_, code)| code.contains("fn sign(")));

        let offenders: Vec<&PathBuf> = crates
            .iter()
            .flatten()
            .filter(|(_, code)| RAW_SIGNING.iter().any(|call| code.contains(call)))
            .map(|(path, _)| path)
            .collect();

        assert!(offenders.is_empty(), "raw signing in {offenders:?}");
    }
}
