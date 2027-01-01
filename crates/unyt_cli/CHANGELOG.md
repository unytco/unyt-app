# Changelog

## [Unreleased]

### Added

- `zome_call reserver --hot-exit-list` swaps HF back for HOT, up to the HF each agent earned from the listed agreements.
- `progenitor hot-exit` lists, adds and removes those agreements.
- `progenitor global set-adjustment --opening-total <HF>` moves a running network to an adjustment that swaps back.

## [1.0.0.0]

First MainNet release of the CLI.

### Changed

- `progenitor holofuel setup` sets the base unit's spender fee to 0%, so an HF spend pays no fee.

## [0.117.0.1]

### Added

- `progenitor global set-migration` and `set-recovery` take `--until <TIMESTAMP>`, and the global definition they write runs to that moment.

## [0.116.0.0]

### Added

- A `unyt_cli` from a CLI release prints that release's version with `--version`, such as `0.116.0.1`.
- `zome_call voucher_payer` pays HoloFuel voucher claims: for each inbound payment request whose note is a payload the voucher worker signed, it reserves the claim with the worker and commits to the request. One-shot, or a daemon with `--run-interval-sec`.
- `unyt_cli` prints its logs to stderr (`RUST_LOG` sets the filter).
- `progenitor holofuel setup --no-hot-bridging-agreement` leaves the Holo Hosting lane's `bridging_agreement` unset, so the app offers no HOT bridging.
- `zome_call credit_limit` prints the credit limit a credit check would grant your agent now.
- `zome_call reserver` runs as a lane's reserver: it reserves each swap commitment sent to it, then accepts it, and rejects one it could not reserve within the adjustment's `reserve_window_seconds`.
- `zome_call execute_rave` runs any smart agreement from a JSON payload and prints the run's hash and output.
- `progenitor global set-recovery` names the network's recovery agent.
- `zome_call get_chain_standing` prints an agent's chain status, warrants and rejected actions, and `zome_call get_recovered_commitments` prints every commitment the network's recovery agreements recovered.
- `progenitor holofuel setup --carry-forward-from <map>` publishes the network's agreements against their counterparts on the fleet it succeeds.
- `progenitor holofuel setup --carry-forward-from` refuses a lock vault other than the one the map's `hot_lock_vault` names.
- `progenitor active-agreements` prints the agreements active on the network it runs on, as the map `holofuel setup --carry-forward-from` reads. It refuses a network with no lanes, a lane read back without its definition, and a role the lanes name different agreements for unless `--allow-lane-conflict` is passed.
- Progenitor surface: `progenitor global get` / `lane list` / `units list` dump a network's applied config as JSON, and `progenitor holofuel setup` stands up the HoloFuel network (two lanes, seven units, six agreements, and a 1% fee on the base unit that the HOT bridging agent and the HOT reserver are exempt from) from agent-key flags, reading agreement templates from the embedded `smart_agreement_library`.

### Changed

- `progenitor extend-windows` takes `--until <TIMESTAMP>` in place of `--days`, and runs the global definition and every lane to that moment.
- `progenitor holofuel setup` gives both lanes the global definition's five-minute window.
- `progenitor holofuel setup` takes `--hot-reserver` in place of `--hf-swapper`.
- `progenitor holofuel setup` takes one or more `--special-agent <AGENT_PUBKEY>=<HF_AMOUNT>`, and the credit check lifts each agent's HF credit by its own amount.
- `progenitor holofuel setup` takes `--global-infra-account`, `--holo-hosting-infra-account` and `--windtunnel-infra-account`, each lane's service infrastructure account, and names no ops account.
- `progenitor holofuel setup --eth-network` takes `base-sepolia` in place of `sepolia`, and the TestNet HOT bridge it publishes by default is on Base Sepolia.
- `progenitor holofuel setup` publishes the TestNet HOT bridge by default, and the MainNet one with `--eth-network mainnet`, `--hot-lock-vault` and `--hot-bridge-url`.
- `progenitor holo-hosting setup` is now `progenitor holofuel setup`.
- `progenitor holofuel setup` writes the global definition once, with the base unit's fee riding on the unit that same write creates. It then waits for that definition to come into effect, judged by the conductor's clock: a run that never sees it says so instead of reporting a network it did not finish configuring.
- Migrated the CLI parser from `structopt` to clap 4 (`derive`); `--folder` is now a `ValueEnum`. Same commands, flags, env fallbacks, and defaults, with `--version` restored.

### Removed

- `zome_call automated_hf_swap` is gone.

## [0.2.0]

- Upgraded to work with RAVE with roles

## [0.1.4]

- Added `get_code_templates_lib` command to see all code templates in the library
