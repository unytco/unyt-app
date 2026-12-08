# Unyt

Unyt is peer-to-peer accounting software built on [Holochain](https://holochain.org): people and communities create their own units of account, transact in them, and run Smart Agreements whose every execution is verified by their peers. This repository holds the Unyt app: its DNA, the RAVE engine that runs Smart Agreements, the desktop and Android app, and its UI.

- Website and user docs: [unyt.co](https://unyt.co)
- Contributing: [CONTRIBUTING.md](./CONTRIBUTING.md), and [AI_POLICY.md](./AI_POLICY.md) if you use AI tools
- Code of Conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- Reporting a vulnerability: [SECURITY.md](./SECURITY.md)

## Documentation

- [Testing](./TESTING.md) — the test tiers, what each proves, how to run them
- [RAVE engine](./docs/rave-engine.md)
- [UI design (Penpot)](https://design.penpot.app/#/workspace?team-id=c514c1fb-1cda-8125-8008-a7fceea525fa&file-id=45145cff-4092-8110-8008-ab7b0dcfd713) — the app's screens and the review pages for UI changes

## Environment Setup

> Prerequisite: set up the Holochain development environment (Nix and Holonix) with Holochain's [Get Started guide](https://developer.holochain.org/get-started/). Holochain's tooling runs on Linux and macOS; on Windows, use WSL2.

import the submodules by running this in the root folder of the repository:

```bash
git submodule update --init --recursive
```

Enter the nix shell by running this in the root folder of the repository:

```bash
nix develop
```

**Run all the other instructions in this README from inside this nix shell, otherwise they won't work**.

### Running 2 agents in dev environment

```bash
make start
```

This will create a network of 2 nodes connected to each other and their respective UIs.

### Running the Tauri desktop app

The Unyt application primarily ships as a [Tauri](https://tauri.app/) desktop / Android app. To launch it locally:

```bash
make launch-tauri
```

### Building the app

A build from this repo alone is Unyt Dev, a developer app: identifier `co.unyt.unyt-app.dev`, binary and deep-link scheme `unyt-app-dev`, and a data folder of its own, so it installs next to any released app. It pins no updater key and names no release repo, so it never updates itself.

```bash
make build-linux        # Linux .deb, full arc (also build-linux-default)
make build-linux-zero   # Linux .deb, zero arc
```

A release names its app in an identity file, a Tauri config merged over `src-tauri/tauri.conf.json`, and builds with it: `make build-linux APP_CONFIG=<file>`, or `yarn tauri build --config <file>`. The file sets:

- `identifier`, `mainBinaryName` and `plugins.deep-link`, the scheme under `desktop.schemes` and `mobile`. The build fails if the file renames some of these and not all, since a kept one is shared with Unyt Dev.
- `productName`, which is also the name the app's screens show.
- `plugins.updater.pubkey`: the key the release's updates are signed with.

The build environment names the network and where the app updates from. Each network value is TestNet's unless the environment names another:

- `VITE_HOT_BRIDGE_URL`: the HOT bridge website, `https://hot-bridge.unyt.dev`.
- `VITE_HOT_LOCK_VAULT`: the lock vault, lower case, `0xf9ca23d23e92c3d7bd08afced901df2ddb173937`.
- `VITE_ETH_NETWORK`: the Ethereum network the bridge reaches, `base-sepolia` or `mainnet`. TestNet's is `base-sepolia`.
- `UNYT_JOINING_SERVICE_URL`: the joining service, `https://joining.unyt.dev`. Empty, the app joins networks in open mode.
- `VITE_MIGRATION_SERVICE_URL`: the migration router, `https://migration.unyt.dev`. Empty, the app never checks for a new version.
- `VITE_VOUCHER_SERVICE_URL`: the HoloFuel voucher service. It has no TestNet value: unset or empty, the app offers no voucher redemption.
- `UNYT_RELEASE_REPO`: the GitHub `owner/name` the app updates from. Unset, the app never updates itself and opens no GitHub release page. A build names one exactly when its identity file pins a `plugins.updater.pubkey` the updater can read, and fails otherwise.

A build names all three HOT bridge values or none.

> **The hosted service URLs above are per release, not permanent.** Each release sets the services it uses, and a URL that works today may move or go away. The `*.unyt.dev` services are TestNet and development infrastructure: they are not rate-limited for heavy use, so do not point load tests, bots or production deployments at them. Run your own joining service (see [`deploy/joining`](./deploy/joining)) for anything beyond trying the app.

When the app starts, its own environment can replace `UNYT_JOINING_SERVICE_URL` and each `VITE_` value above: a non-empty variable of the same name wins, and an empty or unset one keeps the build's. A `VITE_` value set this way is held to the build's rule, the three HOT bridge values come together or not at all, and a bad one shows its error in place of the app. `UNYT_BOOTSTRAP_URL` and `UNYT_RELAY_URL` replace the network's bootstrap and relay servers the same way, but a bad one stops the app.

`VITE_DEV_FEATURES_ENABLED=true` builds in the developer paths: the Prototype password prompt, the modes above Basic, and Ctrl+Shift+L on the network screens. Any other value leaves them out, and a saved mode then reads as Basic. The app's environment at start cannot change it.

Android targets run from the Android shell, `nix develop .#androidDev`: `make build-android` (debug) / `make build-android-release`.

### Running the tests

Every tier — DNA unit tests, sweettest, frontend Vitest, Tauri UI tests — runs as a `make` target from this directory. The map of tiers, what each proves, and how to add tests: [`TESTING.md`](./TESTING.md).

```bash
make test            # sweettest (backend truth, slow)
make ui-test         # frontend Vitest
make tauri-test-mock # the desktop app driven for real, conductor mocked
```

### Packaging the webhapp

The primary distribution of Unyt is the Tauri binary (see above). The webhapp bundle is built separately for embedding in [Moss](#testing-in-moss) and for installation via the Holochain Launcher.

```bash
make package
```

Outputs `unyt.webhapp` (and its subcomponent `unyt.happ`) in `workdir/`.

## Testing in Moss

Make sure you package the web happ (see above).  Then run:

```bash
yarn weave-dev
```

This will launch two instance of Moss.  You can click on "skip setup" to go directly to the groups that have been configured for dev mode with an in instance of Unyt, as specified in: `weave_dev/config.ts`

Note that instance will be completely vanilla with no base-units or smart agreements defined.

## Releasing for Moss

1. After running release the webhapp on github, copy the built `.webhapp` file to your `workdir` directory and then run `yarn weave-hash`
2. Follow the instructions for updating weave-tool-curation in `weave_dev/weave-tool-curation/0.15/README.md` locally pulling the hashes and release dates from step 1.
3. Push the generated tool-list file where it will be publically available and referencable by the LRL curation list (see step 4).
4. Submit a pull request on https://github.com/lightningrodlabs/weave-tool-curation/tree/main/0.15 updating the curation list there to refer to your updated tool list.

NOTE: if you bump the DNA hash in Unyt you MUST create a full new entry in the tool list with a new `versionBranch`.   If you are just bumping the UI or coordinator zomes you can simply add a new version to a given `versionBranch`'s `versions` list.

## License

[![License: FSL-1.1-ALv2](https://img.shields.io/badge/License-FSL--1.1--ALv2-blue.svg)](./LICENSE.md)

Unyt is released under the [Functional Source License, Version 1.1, ALv2 Future License](./LICENSE.md) (FSL-1.1-ALv2). You may use, modify and redistribute it for any purpose except a Competing Use: offering it, or something substantially similar, as a commercial product or service that competes with Unyt. See [fsl.software](https://fsl.software) for the reasoning behind the license.

**Each version becomes Apache 2.0 two years after it is released.** From the second anniversary of the date a version is made available, you may use that version under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0) instead.

Exceptions:

- [`crates/rave_engine`](./crates/rave_engine) is MIT licensed, as is the [Smart Agreement Library](https://github.com/unytco/smart_agreement_library), so agreements and the tooling around them can be reused freely.
- Versions released before the change to FSL remain available under the terms they were released with (CAL-1.0).

Contributions are accepted under the [Contributor License Agreement](./CLA.md); see [CONTRIBUTING.md](./CONTRIBUTING.md).

Copyright (C) 2024 - 2026, Unyt Accounting Software, LTD — [unyt.co](https://unyt.co)
