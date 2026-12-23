//! Each copy must read the bytes the DNA's own type encodes and write them back unchanged.
//! `app_wire.golden` holds what `rave_engine` encodes for the call types, and `v0_2.frozen`
//! is the migration wire its freeze test holds. A decode alone passes a copy that drops a
//! field, so each copy writes the bytes back too.

use std::fmt::Debug;

use holochain::prelude::{ExternIO, SerializedBytes};
use serde::de::DeserializeOwned;
use serde::Serialize;

use super::{AgentSlice, ChainStanding, GetAgentSummaryInput, MigrationInitRequest};

#[path = "../../../crates/rave_engine/src/test_support/fixture.rs"]
mod fixture;
use fixture::entries;

const APP_WIRE: &str =
    include_str!("../../../crates/rave_engine/src/types/ext_types/app_wire.golden");
const MIGRATION_WIRE: &str =
    include_str!("../../../crates/rave_engine/src/types/entries/migration/versions/v0_2.frozen");

fn round_trip<T: DeserializeOwned + Serialize + Debug>(encoded: &str) -> Result<String, String> {
    let bytes = hex::decode(encoded).map_err(|e| e.to_string())?;
    let value: T = ExternIO(bytes).decode().map_err(|e| e.to_string())?;
    let bytes = ExternIO::encode(value).map_err(|e| e.to_string())?;
    Ok(hex::encode(bytes.0))
}

type RoundTrip = fn(&str) -> Result<String, String>;

/// A golden line's name is the type it encodes, with an optional `::case` after it.
const COPIES: [(&str, RoundTrip); 3] = [
    ("AgentSlice", round_trip::<AgentSlice>),
    ("ChainStanding", round_trip::<ChainStanding>),
    ("GetAgentSummaryInput", round_trip::<GetAgentSummaryInput>),
];

#[test]
fn every_call_type_the_app_copies_writes_back_the_bytes_of_the_dna() {
    let golden = entries(APP_WIRE, "app_wire.golden");
    for (copy, _) in COPIES {
        assert!(
            golden
                .keys()
                .any(|name| name.split("::").next() == Some(copy)),
            "app_wire.golden holds no case of {copy}"
        );
    }
    let mut problems = Vec::new();
    for (name, encoded) in golden {
        let type_name = name.split("::").next().unwrap_or_default();
        let Some((_, round_trip)) = COPIES.iter().find(|(copy, _)| *copy == type_name) else {
            problems.push(format!("{name}: the app keeps no copy of {type_name}"));
            continue;
        };
        match round_trip(encoded) {
            Ok(written) if written == encoded => {}
            Ok(written) => problems.push(format!("{name}:\n  dna: {encoded}\n  app: {written}")),
            Err(e) => problems.push(format!("{name}: the copy does not read it: {e}")),
        }
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

/// The UI hands the package over as the JSON the notary serves, and the app installs it
/// as the bytes the DNA's `init` decodes.
#[test]
fn a_migration_package_installs_as_the_bytes_the_dna_decodes() {
    let frozen = entries(MIGRATION_WIRE, "v0_2.frozen");
    let package: MigrationInitRequest =
        serde_json::from_str(frozen["MigrationInitRequest.json"]).unwrap();
    let installed = SerializedBytes::try_from(&package).unwrap();
    assert_eq!(
        hex::encode(installed.bytes()),
        frozen["MigrationInitRequest"]
    );
    assert_eq!(
        round_trip::<MigrationInitRequest>(frozen["MigrationInitRequest"]).as_deref(),
        Ok(frozen["MigrationInitRequest"])
    );
}
