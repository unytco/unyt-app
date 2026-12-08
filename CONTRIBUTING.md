# Contributing to Unyt

Thank you for helping. We welcome bug reports, bug fixes and reproductions, tests, documentation, and well-discussed features.

This repository is the Unyt **app**: a Holochain hApp (the `alliance` DNA), the RAVE engine, the desktop and Android app, and its UI. Two things live elsewhere:

- **Smart Agreement templates** are contributed to the [Smart Agreement Library](https://github.com/unytco/smart_agreement_library), which this repo includes as a submodule.
- **Holochain itself** is contributed upstream at [holochain/holochain](https://github.com/holochain/holochain).

Everyone taking part follows our [Code of Conduct](./CODE_OF_CONDUCT.md). If you use AI tools, read the [AI Policy](./AI_POLICY.md) first. In short: check everything yourself before you send it.

## Before you start

- **Bugs:** open an issue with the steps to reproduce, what you expected, what happened, and your platform and app version.
- **Features and larger changes:** open an issue or discussion first and agree on the approach before writing code. We may close pull requests that don't fit the project's direction.
- **Changes to the DNA's integrity zomes always need agreement first.** See [Changes that affect the network](#changes-that-affect-the-network).
- **Security problems:** never in a public issue. See [SECURITY.md](./SECURITY.md).

## Contributor License Agreement

Before we can merge your first pull request, you must sign the [Contributor License Agreement](./CLA.md). A bot will ask you on the pull request; signing takes one comment.

Why a CLA: Unyt is released under the [Functional Source License](./LICENSE.md), and each version becomes Apache 2.0 after two years. The CLA keeps Unyt able to move the project to a more open license in future, for example if it is handed to a foundation, without having to track down every past contributor. You keep the copyright in your work.

## Development environment

Unyt is built like any other Holochain app, with Nix and Holonix.

1. **Install Nix and Holochain's tools** with Holochain's [Get Started guide](https://developer.holochain.org/get-started/). Troubleshooting is in their [dev tools setup tips](https://developer.holochain.org/get-started/install-advanced/). On Windows, use WSL2 with Ubuntu.
2. **Clone with the submodule.** The Smart Agreement Library is compiled into the app.

   ```bash
   git clone https://github.com/unytco/unyt-app.git
   cd unyt-app
   git submodule update --init --recursive
   ```

3. **Enter the dev shell.** Every command in this guide runs inside it.

   ```bash
   nix develop            # or install direnv: the repo's .envrc enters it for you
   hn-introspect          # shows the Holochain versions the shell provides
   ```

   The flake pins Holonix and [runtime-tauri](https://github.com/holochain/runtime-tauri). For Android, use `nix develop .#androidDev`.

**What runs where.** The DNA, `rave_engine` and the UI's unit tests work on Linux, macOS and WSL2. The desktop app (Tauri) builds and runs on Linux and WSL2 only: its dev shell depends on webkitgtk, which Nix does not support on macOS.

## Running the app

| Command | What it does |
| --- | --- |
| `make launch-tauri` | The desktop app in a separate dev sandbox, with the UI hot-reloading |
| `make launch-tauri-persist` | The same, keeping one agent across restarts; `make sandbox-clean` resets it |
| `make launch-tauri-multi` | Two agents side by side |
| `make start` | Two agents in a local network through hc-spin, with the web UI |

If hc-spin fails on Ubuntu 24.04 or later with a SUID sandbox error, apply the AppArmor fix in Holochain's [setup tips](https://developer.holochain.org/get-started/install-advanced/).

Dev launches join networks in open mode and use no hosted services. See [the README](./README.md#building-the-app) for building a release and the environment it reads.

## Tests

[TESTING.md](./TESTING.md) is the map of what each test level proves and where new tests go. Summary:

| Level | Command | Use it for |
| --- | --- | --- |
| DNA unit | `make unit-test` | Integrity validation rules, pure coordinator logic, `rave_engine`. Fast, no conductor. |
| Sweettest | `make test` | Whole DNA flows on real Holochain conductors. Slow, and the final word on backend behavior. |
| UI unit | `make ui-test`, `make ui-lint`, `make rust-unit` | Vitest over the UI, its type and format checks, and `src-tauri`'s pure logic. |
| Tauri UI | `make tauri-test-mock` | The real built app driven end to end with a mocked conductor (Linux only). |

- Test at the lowest level that proves the change.
- A change in behavior comes with tests. A pull request without them will usually not be merged.
- A bug fix ideally starts with a test that fails before the fix: a DNA unit test or sweettest for the backend, a Vitest test for the UI. A pull request with only a failing reproduction is welcome too.
- We do not use Tryorama. Holochain no longer maintains it, and this repo uses [sweettest](./sweettest) for DNA integration tests.

## Changes that affect the network

A Unyt network is defined by its DNA hash. Anything that changes the hash makes a different network, and existing users cannot reach it without a migration. These change it:

- any change under `dnas/alliance/zomes/integrity/` or to `dnas/alliance/workdir/dna.yaml`,
- the Rust toolchain, the `holonix` or `runtime-tauri` pins in `flake.nix`, and the `build:zomes` flags in `package.json`.

Coordinator zomes (`dnas/alliance/zomes/coordinator/`) can change without a new network, but they must keep working against the DNA of the current release.

CI checks the hashes against `dnas/alliance/build-hashes`. If your change alters the DNA on purpose, run `make dna-hashes`, commit the updated file, and say so at the top of your pull request. Upgrading Holochain or Holonix is a release task the maintainers coordinate; please don't include it in other changes.

Rules for Smart Agreement code that runs in the DNA (exact string amounts, never floats; deterministic execution) are in the library's [rules](https://github.com/unytco/smart_agreement_library/blob/main/docs/smart_agreement_rules.md).

## Pull requests

1. Fork the repository and create a branch off `main` named for the change.
2. Use [Conventional Commits](https://www.conventionalcommits.org/) for the pull request title (`fix:`, `feat:`, `docs:`, `test:`, `refactor:`, `chore:`); pull requests are squash-merged under that title.
3. Add a line to the `## [Unreleased]` section of [CHANGELOG.md](./CHANGELOG.md) for anything a user would notice, under Fixed, Added or Changed, prefixed with the part it affects (`App:`, `UI:`, `DNA:`, `CLI:`). Leave out internal changes. `rave_engine` and `unyt_cli` keep their own changelogs in their crate folders.
4. Before opening the pull request, run `cargo fmt`, `make ui-lint`, and the tests for the levels you touched.
5. Fill in the pull request template, including AI disclosure.

CI runs formatting, clippy, the unit tests and the DNA hash check on every pull request. Sweettest and the Tauri UI tests are expensive, so they run only when a maintainer adds the `ci:sweettest` or `ci:tauri-ui-tests` label. Run them locally and say in the pull request what you ran.

Review is a conversation: reviewers may push small fixes to your branch, and you are welcome to question their suggestions.

## Warnings and formatting

Compiler and clippy warnings are not OK in shared code; CI denies them. Fix the warning. If you can't, a narrowly scoped `#[allow(...)]` with a comment saying why is the next step. Do not disable a lint globally. Rust is formatted with `cargo fmt`, and the UI with prettier through `make ui-lint`.

## CI changes

CI configuration affects everyone. Propose CI changes in their own pull request, not inside an unrelated one. Watch for changes that drop the cache, change lint rules, bump the toolchain, or add steps that run on every pull request.

## Automated changes

Pull requests made only of automated edits (spelling sweeps, mass reformatting, bulk dependency bumps) are discouraged. They usually mix good and bad edits. If you send one, review every change yourself first. We may close low-value automated pull requests.

## License

By contributing, you agree that your contributions are licensed under the terms of the [CLA](./CLA.md) and are distributed under the project's [Functional Source License](./LICENSE.md) (FSL-1.1-ALv2). Contributions to `crates/rave_engine` are distributed under its [MIT license](./crates/rave_engine/LICENSE).

---

Adapted in part from Holochain's [contributing guide](https://github.com/holochain/holochain/blob/develop/CONTRIBUTING.md).
