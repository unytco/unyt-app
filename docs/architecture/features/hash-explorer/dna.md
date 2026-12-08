# hash-explorer — DNA

**DNA:** alliance • **Zomes:** transactor_integrity, transactor

## Status

implemented (since v0.90)

## Scope

Read-only, view-scoped externs that let a third-party observer (the hash explorer SPA, or any agent) inspect alliance state it does not own: a network-wide snapshot, another agent's actionable list, and one-shot agreement/version/rave bundles. No source-chain commits, no `run_rave` — every extern is a fan-out of `get_links` + DHT reads.

## Implemented

- `get_alliance_snapshot`: walks every `InitAgent`-linked agent, once per agent however many links it holds, and reads each agent's chain status, warrants and newest ledger-carrying record into an `AgentSlice` (action seq, warrant flag, chain-closed flag, balance) plus network aggregates (`unit_totals`, `warrants_count`, `chains_closed_count`, `validated_agents_count`). An agent it cannot read yet shows as not validated. `dnas/alliance/zomes/coordinator/transactor/src/externs/alliance_snapshot.rs:6-72`. Registered at `dnas/alliance/zomes/coordinator/transactor/src/externs/mod.rs:1`. The agent set comes from `transactor::init_agent_pubkeys`, which is also what `get_all_agents` reads.
- `get_actionable_transactions_for_agent` — view-scope variant of `get_actionable_transactions`: the caller supplies the **target** agent rather than defaulting to `agent_info()`. `dnas/alliance/zomes/coordinator/transactor/src/externs/core/get.rs:83-90`.
- `get_smart_agreements_with_versions` — every smart agreement in a folder (`Public`/`System`/`Lane`, accepted as a `String` to match the gateway wire shape) with its full version chain and fulfilled flag. `dnas/alliance/zomes/coordinator/transactor/src/externs/smart_agreement.rs:188-262`.
- `get_agreement_bundle` — one-shot bundle for the agreement-detail page: head agreement + other versions, the deduplicated rave union across the head and every version, and the template + template versions. `dnas/alliance/zomes/coordinator/transactor/src/externs/smart_agreement.rs:264-343`.
- Actionable refactor (backward-compatible): `handle_get_actionable_transactions_for_agent` takes an explicit `agent: &AgentPubKey`; the original `handle_get_actionable_transactions` is preserved as a caller-scoped wrapper that passes `agent_info()`. `dnas/alliance/zomes/coordinator/transactor/src/state/actionable.rs:10-88`. The four per-phase helpers gained the same `agent` parameter for their `LinkQuery` anchor: `entries/proposal.rs:138`, `entries/commitment.rs:95`, `entries/accept.rs:108`, `entries/reject.rs:93`.
- Engine types: `GetActionableForAgentInput` + `AgentSlice` at `crates/rave_engine/src/types/ext_types/agent.rs:33` and `:60`; `AllianceSnapshot` at `crates/rave_engine/src/types/ext_types/mod.rs:103`; `GetSmartAgreementsWithVersionsInput`, `GetAgreementBundleOptions`, `SmartAgreementBundle` at `crates/rave_engine/src/types/ext_types/agreements.rs:13`, `:24`, `:55`.
- `UnitMap::retain_positive_only` — keeps only strictly-positive amounts, used to compute alliance supply totals. `crates/rave_engine/src/types/units.rs:96-98`.

## Cases covered

- `get_alliance_snapshot` after a 10-unit direct commit/accept: per-agent slice presence, a positive `action_seq` for every agent, balance matches `get_ledger` (alice `-10.1`, bob `+10`), `unit_totals` counts positive balances only, and all three derived aggregates agree with manual per-agent tallies. Both arc modes. `sweettest/tests/transaction/alliance_snapshot.rs:34-156`.
- `get_actionable_transactions_for_agent`: a third party (carol) sees bob's actionable proposal and the view-scope result matches bob's own caller-scope result hash-for-hash; other buckets empty. Both arc modes. `sweettest/tests/transaction/actionable_for_agent.rs:22-104`. Unknown/bogus pubkey returns an empty `Actionable` rather than erroring. `sweettest/tests/transaction/actionable_for_agent.rs:112-145`.
- `get_smart_agreements_with_versions` + `get_agreement_bundle` end-to-end across versions and raves. Both arc modes. `sweettest/tests/transaction/agreements_bundle.rs:30-232`.
