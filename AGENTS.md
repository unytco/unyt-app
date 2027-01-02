# AGENTS.md

Instructions for AI coding agents working in this repository. Humans: see [CONTRIBUTING.md](./CONTRIBUTING.md). Everyone: the [AI Policy](./AI_POLICY.md) applies. The person who submits the work answers for it, so leave them work they can understand, explain and stand behind.

Unyt is a Holochain app (hApp): peer-to-peer accounting with Smart Agreements whose executions every peer re-runs and validates. It ships mainly as a Tauri desktop and Android app with the Holochain conductor running inside it.

## Recommended skills

- **[holochain-dev](https://github.com/holochain/ai-tools/tree/main/skills/holochain-dev)** (Holochain's ai-tools): current HDK and HDI semantics, the DNA-hash tripwire, sweettest patterns, the `nix develop -c` rule. Install it by copying `skills/holochain-dev/` into `~/.claude/skills/` or your agent's skills folder. In this repo `main` is the integration branch and all work happens on feature branches, so the skill's protected-branch rule applies to `main`.
- **[upgrade-holochain-0.7](https://github.com/holochain/ai-tools/tree/main/skills/upgrade-holochain-0.7)**: only when a maintainer asks for a Holochain upgrade.
- **smart-agreement-authoring**: in the Smart Agreement Library submodule at [`smart_agreement_library/.claude/skills/smart-agreement-authoring/SKILL.md`](./smart_agreement_library/.claude/skills/smart-agreement-authoring/SKILL.md). Use it for any change to a template under `smart_agreement_library/library/`.

Don't rely on remembered Holochain APIs. The root `Cargo.toml` pins `hdk`, `hdi` and sweettest's `holochain`, and `src-tauri/Cargo.toml` pins the app's `holochain`; check APIs against `https://docs.rs/<crate>/<version>` for that pin.

## Environment

- **Run every build and test command inside the Nix dev shell:** `nix develop -c <command>`, or work from an entered `nix develop` shell. "Command not found" or missing-library errors almost always mean the shell wasn't used. Don't install tools globally to fix them.
- **The Smart Agreement Library is a submodule** that the build embeds with `include_dir!`. In a fresh clone or worktree, run `git submodule update --init --recursive` first.
- The desktop app's shell (Tauri, webkitgtk) is Linux only. On macOS, only the DNA, `rave_engine` and UI unit tiers work.

## Commands

All run from the repo root, inside the dev shell. [TESTING.md](./TESTING.md) says what each level proves and where new tests go.

| Purpose | Command |
| --- | --- |
| DNA unit tests (integrity, coordinator helpers, `rave_engine`) | `make unit-test` |
| One crate | `cargo test -p <crate>` (zome crates need `--features transactor_integrity/test-utils`; the app is `cargo test --manifest-path src-tauri/Cargo.toml`) |
| Sweettest (real conductors, slow) | `make test`; one arc mode: `make test-full` / `make test-zero` |
| One sweettest, with logs | `make test-debug TEST=<substring>` |
| UI unit tests / type and format checks | `make ui-test` / `make ui-lint` |
| One Vitest file | `cd ui/white-label && npx vitest run <path>` |
| `src-tauri` and `unyt_cli` unit tests | `make rust-unit` |
| Tauri UI tests, conductor mocked (Linux) | `make tauri-test` |
| Format / lint as CI does | `make fmt`, `make ci-clippy` |
| DNA hash check | `make ci-dna-hashes` (`make dna-hashes` rewrites the file) |
| Run the app | `make launch-tauri` |

While iterating, prefer `make unit-test` and single tests. Run sweettest before calling DNA work done, because it is the only test that shows real behavior across the DHT.

## Layout

| Path | What it is |
| --- | --- |
| `dnas/alliance/zomes/integrity/transactor` | Integrity zome: entry and link types, validation. **Its bytes set the DNA hash.** |
| `dnas/alliance/zomes/coordinator/transactor` | Coordinator zome: the app's zome functions. |
| `dnas/alliance/build-hashes` | The committed DNA hashes CI checks every build against. |
| `crates/rave_engine` | Rhai and JSON Schema engine that executes and validates Smart Agreements (RAVEs). MIT licensed, published to crates.io. |
| `crates/unyt_cli` | Command-line client for a running Unyt conductor. |
| `src-tauri` | The Tauri app: in-process conductor, keystore, backup and restore, joining, updater. The UI talks to it over Tauri IPC, with no websocket. A Cargo workspace with its own `Cargo.lock`, because its `holochain` needs a newer `hdk` than the DNA builds on. |
| `ui/white-label` | The UI (Lit, Vite, Vitest). |
| `sweettest` | DNA integration tests on real conductors (`rstest`, run in both full and zero arc). |
| `tauri-ui-tests` | WebdriverIO tests of the built app. |
| `smart_agreement_library` | Submodule of Smart Agreement templates. MIT licensed, with its own repo and pull requests. |
| `docs/` | Design and reference docs (`rave-engine.md`, `zome-workflows.md`, ...). |

## Rules

- **DNA hash.** Never change files under `dnas/alliance/zomes/integrity/`, `dnas/alliance/workdir/dna.yaml`, `flake.nix` pins, the Rust toolchain or the `build:zomes` flags without the human explicitly asking for a DNA change. When asked, run `make dna-hashes`, commit `dnas/alliance/build-hashes`, and answer `changed` on the pull request template's **DNA hash** line.
- **Coordinator compatibility.** Coordinator changes must keep working against the current release's integrity zome.
- **Money is exact.** Amounts are strings in unit maps (`{ "<unit index>": "<amount>" }`), never floats, from Rhai through Rust to the UI.
- **Chain walks.** `hdi::chain::must_get_agent_activity` is banned by `clippy.toml`; use `rave_engine::helper_fn::walk_authors_chain` or `read_chain` as it says.
- **Warnings are errors.** Clippy runs with `-D warnings`. Fix the cause, or add a narrow `#[allow]` with a reason. Never relax lints globally.
- **Tests.** New behavior gets a test at the lowest level that proves it. UI tests select by custom-element tag and `data-testid="unyt-*"`, never CSS classes or visible text. Vitest is the only UI test runner. Tauri specs named `mocked-*.test.ts` run with the mocked conductor.
- **Hosted services.** Joining, migration, bridge and voucher URLs are set per release (see the README). Don't hard-code them, and don't point tests or scripts at `*.unyt.dev`.
- **Branches and commits.** Branch off `main`. Conventional Commits (`fix:`, `feat:`, ...). Don't commit to `main`, and don't push or open pull requests unless the human asks.
- **Changelog.** User-visible changes get a line under `## [Unreleased]` in `CHANGELOG.md`, prefixed `App:`, `UI:`, `DNA:` or `CLI:`. `rave_engine` and `unyt_cli` keep their own changelogs.
- **CI.** Don't edit `.github/workflows/` as part of an unrelated change.
- **Licensing.** The repo is FSL-1.1-ALv2. `crates/rave_engine` and the Smart Agreement Library are MIT. Don't copy in code under an incompatible license.

## Working with the human

- Keep pull request descriptions short: what changed, why, and how it was tested. No restating the diff.
- Answer the pull request template's **AI use** line as the [AI Policy](./AI_POLICY.md) requires, and leave its checklist for the human to tick: only they can confirm they reviewed the work.
- Never post issue or pull request comments, or answer reviewers, on the human's behalf unless they explicitly ask in this session.
- Report test results honestly: say what you ran, what passed, what you skipped, and why.
