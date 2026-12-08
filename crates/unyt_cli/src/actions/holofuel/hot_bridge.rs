use crate::library::{fill_placeholders, fixed_input};
use anyhow::{anyhow, bail, ensure, Result};
use rave_engine::types::entries::{AgreementDefInput, InputRules};
use serde::Serialize;
use serde_json::Value;
use std::net::Ipv4Addr;
use std::str::FromStr;
use url::Host;

pub(super) const TESTNET_LOCK_VAULT: &str = "0xf9ca23d23e92c3d7bd08afced901df2ddb173937";
const TESTNET_BRIDGE_URL: &str = "https://hot-bridge.unyt.dev";
/// The input rule [`HotBridgeNetwork::fill`] fixes the vault into, and the one the
/// bridge reads it from on every run.
pub(crate) const LOCK_VAULT_INPUT: &str = "lock_vault_address";

#[derive(Debug, clap::Args)]
pub struct HotBridgeArgs {
    /// The Ethereum network the HOT bridge reaches.
    #[arg(long, value_enum, default_value_t = EthNetwork::BaseSepolia)]
    eth_network: EthNetwork,
    /// The HoloLockVault the bridge orchestrator watches, as 0x and 40 hex digits. A
    /// mixed case address must pass its EIP-55 checksum. The HOT bridge credits
    /// deposits to it and pays withdrawals from it, and it is published lower case.
    /// On base-sepolia it defaults to the TestNet vault
    /// 0xf9ca23d23e92c3d7bd08afced901df2ddb173937; on mainnet it is required. With
    /// --carry-forward-from it must be the vault the carried bridge holds, and when the
    /// predecessor map names that vault the setup refuses any other.
    #[arg(long)]
    hot_lock_vault: Option<LockVault>,
    /// The bridge website's origin: https, or plain http on localhost or 127.0.0.1, with
    /// no path. The app's Transfer In opens its `/lock` page. On base-sepolia it defaults to
    /// https://hot-bridge.unyt.dev; on mainnet it is required.
    #[arg(long)]
    hot_bridge_url: Option<BridgeUrl>,
}

#[derive(Debug, Serialize)]
pub struct HotBridgeNetwork {
    eth_network: EthNetwork,
    hot_lock_vault: LockVault,
    hot_bridge_url: BridgeUrl,
}

impl HotBridgeArgs {
    pub(super) fn resolve(&self) -> Result<HotBridgeNetwork> {
        let (hot_lock_vault, hot_bridge_url) =
            match (self.eth_network, &self.hot_lock_vault, &self.hot_bridge_url) {
                (EthNetwork::BaseSepolia, vault, url) => (
                    or_testnet(vault, TESTNET_LOCK_VAULT)?,
                    or_testnet(url, TESTNET_BRIDGE_URL)?,
                ),
                (EthNetwork::Mainnet, Some(vault), Some(url)) => (vault.clone(), url.clone()),
                (EthNetwork::Mainnet, vault, url) => {
                    let missing: Vec<&str> = [
                        ("--hot-lock-vault", vault.is_none()),
                        ("--hot-bridge-url", url.is_none()),
                    ]
                    .into_iter()
                    .filter_map(|(flag, absent)| absent.then_some(flag))
                    .collect();
                    bail!(
                        "--eth-network mainnet takes no TestNet default; give {}",
                        missing.join(" and ")
                    );
                }
            };
        Ok(HotBridgeNetwork {
            eth_network: self.eth_network,
            hot_lock_vault,
            hot_bridge_url,
        })
    }
}

fn or_testnet<T: Clone + FromStr<Err = String>>(given: &Option<T>, default: &str) -> Result<T> {
    match given {
        Some(value) => Ok(value.clone()),
        None => default.parse().map_err(|e: String| anyhow!(e)),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, clap::ValueEnum)]
#[serde(rename_all = "kebab-case")]
pub enum EthNetwork {
    BaseSepolia,
    Mainnet,
}

struct Wording {
    network_name: &'static str,
    bridging_unit_name: &'static str,
    transfer_out_description: &'static str,
    transfer_in_description: &'static str,
}

impl EthNetwork {
    fn wording(self) -> Wording {
        match self {
            Self::BaseSepolia => Wording {
                network_name: "Base Sepolia Blockchain (TestNet)",
                bridging_unit_name: "Mock Hot Token",
                transfer_out_description:
                    "This is used to transfer Mirror HOT into the Base Sepolia Blockchain (TestNet)",
                transfer_in_description:
                    "This is used to request HOT from the Base Sepolia Blockchain (TestNet)",
            },
            Self::Mainnet => Wording {
                network_name: "Ethereum",
                bridging_unit_name: "Holo Token",
                transfer_out_description: "This is used to transfer Mirror HOT into Ethereum",
                transfer_in_description: "This is used to request HOT from Ethereum",
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LockVault(String);

impl FromStr for LockVault {
    type Err = String;

    fn from_str(address: &str) -> Result<Self, String> {
        let Some(hex) = address
            .strip_prefix("0x")
            .filter(|hex| hex.len() == 40 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            return Err(format!("`{address}` is not 0x followed by 40 hex digits"));
        };
        let lower = hex.to_ascii_lowercase();
        let mixed = hex != lower && hex != hex.to_ascii_uppercase();
        if mixed && hex != eip55(&lower) {
            return Err(format!(
                "`{address}` fails its EIP-55 checksum, so a digit or its case is mistyped"
            ));
        }
        Ok(Self(format!("0x{lower}")))
    }
}

/// The checksummed spelling of an address's 40 lower case hex digits.
fn eip55(lower: &str) -> String {
    use tiny_keccak::{Hasher, Keccak};
    let mut hash = [0u8; 32];
    let mut keccak = Keccak::v256();
    keccak.update(lower.as_bytes());
    keccak.finalize(&mut hash);
    lower
        .chars()
        .enumerate()
        .map(|(at, digit)| {
            let nibble = (hash[at / 2] >> if at % 2 == 0 { 4 } else { 0 }) & 0xf;
            if nibble >= 8 {
                digit.to_ascii_uppercase()
            } else {
                digit
            }
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BridgeUrl(String);

impl FromStr for BridgeUrl {
    type Err = String;

    fn from_str(address: &str) -> Result<Self, String> {
        let url = url::Url::parse(address).map_err(|e| format!("`{address}` is not a URL: {e}"))?;
        let loopback = match url.host() {
            Some(Host::Domain(name)) => name == "localhost",
            Some(Host::Ipv4(ip)) => ip == Ipv4Addr::LOCALHOST,
            _ => false,
        };
        let secure = url.scheme() == "https" || (url.scheme() == "http" && loopback);
        let origin = url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none();
        if !(secure && origin) {
            return Err(format!(
                "`{address}` is not an https origin such as {TESTNET_BRIDGE_URL}; plain http is \
                 taken only for localhost and 127.0.0.1"
            ));
        }
        Ok(Self(url.as_str().trim_end_matches('/').to_string()))
    }
}

impl HotBridgeNetwork {
    pub fn testnet() -> Result<Self> {
        HotBridgeArgs {
            eth_network: EthNetwork::BaseSepolia,
            hot_lock_vault: None,
            hot_bridge_url: None,
        }
        .resolve()
    }

    pub fn lock_vault(&self) -> &str {
        &self.hot_lock_vault.0
    }

    /// `carried` is the vault the predecessor's bridge keys its state on, as the
    /// predecessor map names it.
    pub(super) fn require_carried_vault(&self, carried: &str) -> Result<()> {
        let carried: LockVault = carried
            .parse()
            .map_err(|e: String| anyhow!("the predecessor map's hot_lock_vault: {e}"))?;
        ensure!(
            carried == self.hot_lock_vault,
            "--hot-lock-vault {} is not the vault the carried bridge holds, {}; the new bridge \
             would stop on every run",
            self.hot_lock_vault.0,
            carried.0
        );
        Ok(())
    }

    /// Fill a bridge template that takes its vault and network values as inputs:
    /// `_automation_bridging_hot_blockchain` or `_lane_bridging_unyt`.
    pub fn fill(
        &self,
        input_rules: &mut InputRules,
        definition_input: &mut AgreementDefInput,
    ) -> Result<()> {
        let vault = self.hot_lock_vault.0.as_str();
        fixed_input(input_rules, LOCK_VAULT_INPUT, Value::String(vault.into()))?;
        let wording = self.eth_network.wording();
        fill_placeholders(
            &mut definition_input.0,
            &[
                ("SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS", vault),
                (
                    "SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL",
                    &format!("{}/lock", self.hot_bridge_url.0),
                ),
                (
                    "SHOULD_BE_REPLACED_WITH_ETH_NETWORK_NAME",
                    wording.network_name,
                ),
                (
                    "SHOULD_BE_REPLACED_WITH_BRIDGING_UNIT_NAME",
                    wording.bridging_unit_name,
                ),
                (
                    "SHOULD_BE_REPLACED_WITH_TRANSFER_OUT_DESCRIPTION",
                    wording.transfer_out_description,
                ),
                (
                    "SHOULD_BE_REPLACED_WITH_TRANSFER_IN_DESCRIPTION",
                    wording.transfer_in_description,
                ),
            ],
        )
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::library::{load_template, Library, LoadedTemplate};
    use rave_engine::types::Instruction;
    use serde_json::json;

    pub(crate) fn base_sepolia() -> HotBridgeNetwork {
        HotBridgeNetwork {
            eth_network: EthNetwork::BaseSepolia,
            hot_lock_vault: "0xF9ca23d23E92C3D7BD08AfCED901Df2Ddb173937"
                .parse()
                .unwrap(),
            hot_bridge_url: "https://hot-bridge.unyt.dev".parse().unwrap(),
        }
    }

    fn fill(network: &HotBridgeNetwork, bridge: &mut LoadedTemplate) -> Result<()> {
        network.fill(
            &mut bridge.agreement.input_rules,
            &mut bridge.code_template.agreement_definition_input,
        )
    }

    pub(crate) fn vault_input(bridge: &LoadedTemplate) -> Value {
        let rules: Vec<_> = bridge
            .agreement
            .input_rules
            .0
            .iter()
            .filter(|rule| rule.name == LOCK_VAULT_INPUT)
            .collect();
        match rules.as_slice() {
            [rule] => match &rule.instruction {
                Instruction::Fixed(vault) => vault.clone(),
                other => panic!("the vault is not Fixed: {other:?}"),
            },
            rules => panic!("{} vault rules", rules.len()),
        }
    }

    pub(crate) fn ui_properties(bridge: &LoadedTemplate) -> Value {
        bridge.code_template.agreement_definition_input.0["properties"]["ui_properties"]
            ["properties"]
            .clone()
    }

    pub(crate) fn testnet_ui_properties() -> Value {
        json!({
            "transfer_out": {
                "type": "blockchain_bridging",
                "description": "This is used to transfer Mirror HOT into the Base Sepolia Blockchain (TestNet)",
                "network_name": "Base Sepolia Blockchain (TestNet)",
                "ct_role_id": "withdrawer",
                "contract_address": TESTNET_LOCK_VAULT,
                "bridging_unit": {
                    "description": "Since the units are from this network, the index is 0",
                    "index": 1,
                    "name": "Mock Hot Token",
                    "symbol": "HOT"
                }
            },
            "transfer_in": {
                "type": "blockchain_bridging",
                "description": "This is used to request HOT from the Base Sepolia Blockchain (TestNet)",
                "network_name": "Base Sepolia Blockchain (TestNet)",
                "source_bridging_link": "https://hot-bridge.unyt.dev/lock",
                "bridging_unit": {
                    "description": "Since the units are from this network, the index is 0",
                    "index": 1,
                    "name": "Mock Hot Token",
                    "symbol": "HOT"
                }
            }
        })
    }

    #[test]
    fn base_sepolia_reproduces_the_testnet_bridge_exactly() {
        let mut bridge =
            load_template(&Library::Embedded, "_automation_bridging_hot_blockchain").unwrap();
        fill(&base_sepolia(), &mut bridge).unwrap();
        assert_eq!(vault_input(&bridge), json!(TESTNET_LOCK_VAULT));
        assert_eq!(ui_properties(&bridge), testnet_ui_properties());
    }

    /// The app's address check reads a network name holding "eth" or "blockchain" as
    /// Ethereum (`ui/white-label/src/utils/validation.ts`, `inferInfrastructure`).
    #[test]
    fn both_network_names_ask_the_app_for_an_ethereum_address() {
        use clap::ValueEnum;
        for network in EthNetwork::value_variants() {
            let name = network.wording().network_name.to_lowercase();
            assert!(
                name.contains("eth") || name.contains("blockchain"),
                "{network:?}: {name}"
            );
        }
    }

    #[test]
    fn the_setup_reports_the_network_as_its_flag_names_it() {
        use clap::ValueEnum;
        for network in EthNetwork::value_variants() {
            let flag = network.to_possible_value().unwrap();
            assert_eq!(serde_json::to_value(network).unwrap(), flag.get_name());
        }
    }

    #[test]
    fn a_vault_is_0x_and_40_hex_digits() {
        assert_eq!(
            "0xF9ca23d23E92C3D7BD08AfCED901Df2Ddb173937".parse(),
            Ok(LockVault(TESTNET_LOCK_VAULT.into()))
        );
        let hex = &TESTNET_LOCK_VAULT[2..];
        for refused in [
            String::new(),
            "SHOULD_BE_REPLACED_WITH_LOCK_VAULT_ADDRESS".into(),
            hex.into(),
            format!("0X{hex}"),
            TESTNET_LOCK_VAULT[..41].into(),
            format!("{TESTNET_LOCK_VAULT}a"),
            format!("0xg{}", &hex[1..]),
            format!(" {TESTNET_LOCK_VAULT}"),
        ] {
            assert!(refused.parse::<LockVault>().is_err(), "{refused}");
        }
    }

    #[test]
    fn a_mixed_case_vault_passes_its_eip55_checksum() {
        for accepted in [
            "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
            "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
            "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
            "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
            "0x52908400098527886E0F7030069857D2E4169EE7",
            "0xde709f2102306220921060314715629080e2fb77",
        ] {
            assert_eq!(
                accepted.parse(),
                Ok(LockVault(accepted.to_ascii_lowercase())),
                "{accepted}"
            );
        }
        for mistyped in [
            "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD",
            "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee",
            "0xF9ca23d23E92C3D7BD08AfCED901Df2DdB173937",
        ] {
            let refusal = mistyped.parse::<LockVault>().unwrap_err();
            assert!(refusal.contains("EIP-55"), "{mistyped}: {refusal}");
        }
    }

    #[test]
    fn an_all_lower_or_all_upper_vault_carries_no_checksum() {
        for uncased in [
            TESTNET_LOCK_VAULT.to_string(),
            format!("0x{}", TESTNET_LOCK_VAULT[2..].to_ascii_uppercase()),
        ] {
            assert_eq!(
                uncased.parse(),
                Ok(LockVault(TESTNET_LOCK_VAULT.into())),
                "{uncased}"
            );
        }
    }

    #[test]
    fn a_bridge_url_is_an_https_origin() {
        for (given, kept) in [
            ("https://hot-bridge.unyt.dev", "https://hot-bridge.unyt.dev"),
            (
                "https://hot-bridge.unyt.dev/",
                "https://hot-bridge.unyt.dev",
            ),
            ("HTTPS://Bridge.Example.org/", "https://bridge.example.org"),
            (
                "https://bridge.example.org:8443",
                "https://bridge.example.org:8443",
            ),
            ("http://localhost:5173", "http://localhost:5173"),
            ("http://127.0.0.1:8080/", "http://127.0.0.1:8080"),
        ] {
            assert_eq!(given.parse(), Ok(BridgeUrl(kept.into())), "{given}");
        }
        for refused in [
            "",
            "hot-bridge.unyt.dev",
            "ftp://hot-bridge.unyt.dev",
            "javascript:alert(1)",
            "http://hot-bridge.unyt.dev",
            "http://localhost.example.org",
            "http://[::1]:5173",
            "http://127.0.0.2",
            "https://user:secret@hot-bridge.unyt.dev",
            "https://user@hot-bridge.unyt.dev",
            "https://hot-bridge.unyt.dev/?network=mainnet",
            "https://hot-bridge.unyt.dev/#lock",
            "https://hot-bridge.unyt.dev/lock",
            "https://hot-bridge.unyt.dev/claim",
            "https://bridge.example.org/hot",
        ] {
            assert!(refused.parse::<BridgeUrl>().is_err(), "{refused}");
        }
    }

    #[test]
    fn a_template_missing_a_value_the_setup_fills_refuses() {
        let mut bridge =
            load_template(&Library::Embedded, "_automation_bridging_hot_blockchain").unwrap();
        bridge.code_template.agreement_definition_input.0["properties"]["ui_properties"]
            ["properties"]["transfer_in"]["source_bridging_link"] =
            json!("https://hot-bridge.unyt.dev/lock");
        let err = fill(&base_sepolia(), &mut bridge).unwrap_err().to_string();
        assert!(
            err.contains("SHOULD_BE_REPLACED_WITH_LOCK_PAGE_URL"),
            "{err}"
        );
    }
}
