# Zome Workflows

The unyt application runs on a single Holochain DNA called **alliance**, which contains two zomes:

- **transactor_integrity** -- validates all entries, links, and membrane proofs
- **transactor** -- coordinator zome that exposes the public API and orchestrates all workflows

Entry types and link types are defined in the `rave_engine` crate, not locally in the zome. The coordinator imports them and builds workflows on top.

This document covers the five core workflows. For RAVE execution details, see [rave-engine.md](./rave-engine.md).

---

## 1. P2P Negotiation

Two agents negotiate a transfer of units through a multi-step state machine. Each step commits an entry to the spender's or receiver's source chain, updates their ledger (balance, committed balance, fees), and creates notification links so the counterparty's UI is updated in real time via `post_commit` signals.

```mermaid
graph TB
    Start(["Start"]) --> Proposal["Spender: Proposal"]
    Proposal --> Counter["Counterparty: Counter-Proposal"]
    Proposal --> Reject1["Counterparty: Reject"]
    Proposal --> CommitToProposal["Spender: Commit to Proposal"]

    Counter --> Counter
    Counter --> Reject2["Original Proposer: Reject"]
    Counter --> CommitToProposal

    CommitToProposal --> Accept["Receiver: Accept"]
    CommitToProposal --> Reject3["Receiver: Reject"]

    Accept --> Receipt["Spender: Receipt"]
    Receipt --> Done(["Transaction Complete"])

    Reject1 --> Reclaim1["Proposer: Reclaim"]
    Reject2 --> Reclaim2["Counter-Proposer: Reclaim"]
    Reject3 --> Reclaim3["Committer: Reclaim"]

    Reclaim1 --> End1(["Funds Reclaimed"])
    Reclaim2 --> End2(["Funds Reclaimed"])
    Reclaim3 --> End3(["Funds Reclaimed"])
```

**Ledger effects:** A Proposal reserves its amount and its fee in `proposed_balance`. A Commitment takes its amount and its fee from `balance`, and adds the fee to `fees_owed`. Accept confirms the transfer. Receipt finalizes it, moving the funds to the receiver's balance. Reject releases the hold. Reclaim gives the author back a rejected proposal's whole reservation, or a rejected commitment's units without its fee.

**Fee collection** is checked on every spend-side action (`Proposal`, `Commitment`, `Accept`). Fees accrue per unit. Once any unit reaches that unit's trigger, a parked spend is automatically created transferring every unit that owes anything to the fee collection agreement's authorized executor.

**Credit checks** run before any action that would push the spender's balance negative. The spender first runs the global definition's `compute_credit_limit` agreement, and validation reads the limit only from that run, which must be the newest RAVE on the spender's chain.

**Key functions:** `create_proposal`, `create_counter_proposal`, `create_commit_to_proposal`, `create_commitment` (direct, no prior proposal), `create_accept`, `create_receipt_for_accept`, `create_reject_proposal`, `create_reclaim_balance`

---

## 2. RAVE Execution

A RAVE (Record of Agreement Verifiably Executed) allows programmable multi-party transactions. An executor runs a Rhai script defined in a Code Template, constrained by a Smart Agreement, against parked inputs from participants.

```mermaid
sequenceDiagram
    participant Executor
    participant Coordinator as Transactor Zome
    participant Engine as Rhai Engine

    Executor->>Coordinator: execute_rave(ea_id, inputs, links)
    Coordinator->>Coordinator: Load SmartAgreement + CodeTemplate
    Coordinator->>Coordinator: Collect the EA's links parked to this executor
    Coordinator->>Engine: execute(collected_inputs, code, preset_vars)
    Engine-->>Coordinator: RAVEOutput (allocations, rejected/redacted links)
    Coordinator->>Coordinator: Filter links, re-collect if needed
    Coordinator->>Coordinator: Commit RAVE entry
    Coordinator->>Coordinator: Create notification links for receivers
    Coordinator->>Coordinator: Delete consumed parked links
```

A link is consumed when its own flag says so or the executor files it under a consumed input. A RAVE consumes one only if it is parked to the RAVE's author, and only once per agreement. Any other parked link may be read by any executor, though the stock app keeps only the links parked to its own agent.

After execution, each receiver sees the RAVE as an incoming transaction and calls `create_receipt_from_rave` or `create_collect_from_rave` to finalize their side and update their ledger.

For full details on the execution pipeline, input/output types, and validation, see [rave-engine.md](./rave-engine.md).

**Key functions:** `execute_rave`, `create_receipt_from_rave`, `create_collect_from_rave`, `create_parked_link`, `create_parked_spend`, `accept_paying_parked_invoice`

---

## 3. Bridging

Bridging moves units between two separate unyt networks (different DNAs). It uses a pair of **bridge agents** -- one on each network -- that relay requests and execute agreements on behalf of users.

The Unyt-to-Unyt bridge is out of scope for this release, and its externs answer only calls under their own cell's agent key. A transfer-in request stops at the mirror bridge agent, and the source bridge (N1) reaches the destination bridge's (N2) `__unyt_bridging_n2_oracle_deposit` only when both bridge cells run under one agent key. With two keys, N1 still collects the withdrawal and reports success, and nothing is deposited.

### Transfer In (withdrawal from source network)

```mermaid
sequenceDiagram
    participant User as Requesting User
    participant MirrorBridge as Mirror Bridge Agent
    participant SourceBridge as Source Bridge Agent
    participant Withdrawer as Source Agent (Withdrawer)

    User->>MirrorBridge: trigger_transfer_in_request
    MirrorBridge->>SourceBridge: __forward_transfer_in_request (cross-DNA call)
    SourceBridge->>Withdrawer: __listening_for_transfer_in_request (call_remote)
    Withdrawer->>Withdrawer: __notify_user_of_transfer_in_request (emit signal to UI)
```

The withdrawer's UI shows the request. Once approved, the withdrawal executes through the bridging agreement RAVE.

### Scheduled Collection and Deposit (N1 -> N2)

The bridge agent on the source side (`N1`) periodically calls `schedule_unyt_bridging_n1_collect_withdrawals` to execute the bridging agreement, collect withdrawal amounts, and create receipts. It then calls across to the destination bridge agent (`N2`) via `__unyt_bridging_n2_oracle_deposit`, which parks proof-of-deposit links. The N2 bridge agent runs `unyt_bridging_n2_initiate_deposit` to process those deposits -- adjusting credit limits and executing the bridging agreement to mint units on the destination network.

**Key functions:** `trigger_transfer_in_request`, `schedule_unyt_bridging_n1_collect_withdrawals`, `unyt_bridging_n2_initiate_deposit`, `__unyt_bridging_n2_oracle_deposit`

---

## 4. Migration

Migration moves an agent's balance from a source DNA version to a successor. It is agent-initiated: there is no central migrator. The close is attested by **M-of-N notaries** of the source network, configured in the GlobalDefinition's `MigrationConfig` (`closing_notaries` + `closing_threshold`, the approved `upgrade_targets`, and per-predecessor `opening_predecessors` trust on the successor side). A close binds to exactly **one** target DNA, which may skip intermediate versions. Notaries attest only a chain that has already closed.

```mermaid
sequenceDiagram
    participant Agent_v1 as Agent (source DNA)
    participant Notary_v1 as Notary (source DNA)
    participant Agent_v2 as Agent (target DNA)

    Agent_v1->>Agent_v1: drop_off_fees(), clearing owed fees first
    Agent_v1->>Agent_v1: prepare_closing_summary(target_dna_hash)
    Note over Agent_v1: target must be in the source GD's upgrade_targets

    loop per closing notary, until M of N approve
        Agent_v1->>Notary_v1: request_close_check -> notary_check_closing_summary
        Notary_v1-->>Agent_v1: verdict only (recomputes the closing state, signs nothing)
    end

    Agent_v1->>Agent_v1: close_agent_chain(payload)
    Note over Agent_v1: Commits ClosingStateSummary, then close_chain

    loop per closing notary, until M of N attest (via the migration-service)
        Notary_v1->>Notary_v1: notary_attest_close(agent), reading the closed chain
        Note over Notary_v1: runs the close validator on the summary, signs {payload, close action hash}, commits nothing
    end

    Agent_v2->>Agent_v2: install_app with {payload, M signatures, close action} as the alliance role's init_properties
    Note over Agent_v2: init commits OpeningStateSummary + open_chain back to the source, with no opening zome call
```

**Before closing:** The agent must have zero outstanding fees. The `SummaryStatePayload` pins the chain top (any chain activity after preparing voids it), embeds the bound `target_dna_hash`, and carries opening balance, closing balance, carry-forward units, and a summary of all transaction action hashes. Each asked notary refuses unless it is a listed closing notary and the target is approved, then checks the agent is not warranted, the chain top, and recomputes the closing state. It returns only a verdict, so a user learns of a problem before closing irreversibly.

**Closing:** The `ClosingStateSummary` carries no signatures. Its validator requires a payload naming the author and this DNA as source, the source GD it references in effect at the summary, the target in that GD's `upgrade_targets`, a closing pair that is not disabled, the pinned chain top, no earlier `ClosingStateSummary` on the chain, and the same recompute. Every validator that walks the author's chain refuses an action after the `CloseChain`.

**Attesting:** After the close, a listed closing notary signs `{payload, close action hash}` only when the agent is unwarranted, its chain is closed by a `CloseChain` it signed, and the `ClosingStateSummary` directly before that close is its own, is fetched valid, passes the notary's rerun of the close validator, and names a GD the progenitor wrote. A summary the notary's own rerun refuses, or whose GD the progenitor did not write, answers `NoCloseFound`, a permanent refusal. When the notary cannot read the chain or fetch the summary or its GD as valid, it answers the retryable `UnableToVerify` and signs nothing. The notary commits nothing, so it serves many agents at once. The migration-service collects M such signatures.

**Opening requirements:** There is no post-install opening call: the successor cell's `init` reads the install-time `init_properties`, verifies the notary signatures over `{payload, close action hash}` against the `opening_predecessors` entry for the source DNA, checks the payload's `target_dna_hash` is the DNA being opened, and commits the `OpeningStateSummary` + `open_chain`. The `OpeningStateSummary` is valid only as the chain's first DNA-declared entry, after nothing but the author's `InitAgent` link, so a chain opens once. A failed open fails `init` (and the install is retried, e.g. when the successor's GlobalDefinition is not yet in effect), so a migrating install only ever comes up with an open, migrated chain.

**Key functions:** `drop_off_fees`, `preview_migration_state`, `prepare_closing_summary`, `request_close_check`, `notary_check_closing_summary`, `close_agent_chain`, `notary_attest_close`, `get_migration_close_state`, `verify_if_migrated`

---

## 5. Global Configuration

A **progenitor** (the founding agent of the network, identified by `progenitor_pubkey` in DNA properties) configures the economic rules. All global config entries are validated in the integrity zome to ensure only the progenitor can create or update them.

### Setup sequence

1. **Global Definition** -- `initialize_global_definition` creates the root configuration: the per-unit transaction fees (percent, cap and collection trigger for each unit charged), special agents (fee collectors, bridging agents), and references to system agreements (fee collection, credit limit, bridging).

2. **Lanes** -- `initialize_lane` creates a lane with basic properties (name, description, currency symbol), unit definitions, and a lane definition linking units to their agreements. Lanes scope how different unit types behave within the network.

3. **Global Units** -- `add_global_units` registers unit definitions that can be used across lanes. `update_unit_def` modifies existing units.

4. **Conversion Tables** -- `create_conversion_table` sets exchange rates between units, stored as DataBlob entries and anchored under a system path.

Lanes, units, and conversion tables are anchored under system paths (`AlliancePaths`) so all agents can discover them via link queries.

**Key functions:** `initialize_global_definition`, `initialize_lane`, `add_global_units`, `update_unit_def`, `update_lane_definition`, `update_lane_basic_properties`, `create_conversion_table`
