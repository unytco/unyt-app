DNAs: build

# `--ignore-engines` throughout: @holochain/hc-spin-rust-utils (via the
# @holochain/hc-spin dev launcher on 0.7) declares `engines.node >= 24`, which
# fails the whole install with `Found incompatible module`. Node 22 is deliberate
# — it is package.json's own floor and what the nix dev shell ships — and hc-spin
# is a `yarn launch:happ` tool no build or test tier loads.
install:
	@if [ -d node_modules ]; then \
		echo "node_modules already exists, skipping install"; \
	else \
		if [ -n "$$CI" ] && [ -z "$$BUILD_WEAVE_CLI" ]; then \
			echo "CI detected and BUILD_WEAVE_CLI not set, skipping postinstall scripts"; \
			yarn install --ignore-scripts --ignore-engines; \
		else \
			yarn install --ignore-engines; \
		fi \
	fi

force-install:
	yarn install --ignore-engines

build: install
	yarn build:happ

build-unyt-cli: install
	cd crates/unyt_cli && cargo build --release

build-weave-cli:
	@if [ -d node_modules/@theweave/cli ]; then \
		cd node_modules/@theweave/cli && yarn postinstall || npm run postinstall || node ./fetch-binaries.mjs; \
	else \
		echo "Error: @theweave/cli not found. Run 'make install BUILD_WEAVE_CLI=1' first."; \
		exit 1; \
	fi

# Sweettest (Rust SweetTests) Targets
# Use nextest if available, otherwise fall back to cargo test
# Check if cargo-nextest is available
HAS_NEXTEST := $(shell command -v cargo-nextest >/dev/null 2>&1 && echo "yes" || echo "no")

# The arc legs, by rstest case name ("<test>::case_N_zero_arc"). The full leg also runs
# the tests that take no arc mode, so every test runs in one leg.
ARC_full := not test(/_zero_arc$$/)
ARC_zero := test(/_zero_arc$$/)

ifeq ($(HAS_NEXTEST),yes)
test: build
	cargo nextest run --package sweettest

test-full: build
	cargo nextest run --package sweettest -E '$(ARC_full)'

test-zero: build
	cargo nextest run --package sweettest -E '$(ARC_zero)'
else
test: build
	cargo test --package sweettest -- --nocapture --test-threads=1

test-full: build
	cargo test --package sweettest -- --nocapture --test-threads=1 --skip _zero_arc

test-zero: build
	cargo test --package sweettest -- --nocapture --test-threads=1 _zero_arc
endif

ifeq ($(HAS_NEXTEST),yes)
# Usage: make test-debug TEST=holo_hosting_pos
test-debug: build
	RUST_BACKTRACE=1 RUST_LIB_BACKTRACE=0 WASM_LOG=debug RUST_LOG=debug cargo nextest run --package sweettest --no-capture -E 'test(/$(TEST)/)'

# Usage: make test-full-debug TEST=holo_hosting_pos
test-full-debug: build
	RUST_BACKTRACE=1 RUST_LIB_BACKTRACE=0 WASM_LOG=debug RUST_LOG=debug cargo nextest run --package sweettest --no-capture -E '$(ARC_full) and test(/$(TEST)/)'

# Usage: make test-zero-debug TEST=holo_hosting_pos
test-zero-debug: build
	RUST_BACKTRACE=1 RUST_LIB_BACKTRACE=0 WASM_LOG=debug RUST_LOG=debug cargo nextest run --package sweettest --no-capture -E '$(ARC_zero) and test(/$(TEST)/)'
else
# Usage: make test-debug TEST=holo_hosting_pos
test-debug: build
	RUST_BACKTRACE=1 RUST_LIB_BACKTRACE=0 WASM_LOG=debug RUST_LOG=debug cargo test --package sweettest -- --nocapture --test-threads=1 $(TEST)

test-debug-full test-debug-zero:
	@echo "test-debug-full / test-debug-zero require cargo-nextest for AND filtering."
	@echo "Install with: cargo install cargo-nextest --locked"
	@exit 1
endif

# One of the four shards CI runs a leg on: make test-shard ARC=full SHARD=1
# Shard N runs test group shard-N (.config/nextest.toml) and a slice of the ungrouped tests.
test-shard: build
	slice=$$(cargo nextest list --package sweettest --message-format oneline --color never \
		-E '$(ARC_$(ARC)) and group(=@global)' --partition slice:$(SHARD)/4) || exit $$?; \
	tests=$$(printf '%s\n' "$$slice" | awk 'NF { if ($$2 !~ /^[A-Za-z0-9_:]+$$/) exit 1; printf " | test(=%s)", $$2 }') \
		|| { echo "test-shard: nextest listed a test name it cannot select" >&2; exit 1; }; \
	cargo nextest run --package sweettest -E "$(ARC_$(ARC)) and (group(=shard-$(SHARD))$$tests)"


# RAVE Engine Test Targets
test-crate:
	cd crates/rave_engine && cargo test --all-features -- --nocapture

start:
	git submodule update && WASM_LOG=debug RUST_LOG=warn UI_SKIN=white-label yarn start

# use only if you have switched to this fork of hc-spin: 
# https://github.com/holochain/hc-spin/compare/main-0.6...feat/multiple-apps?expand=1
start-bridging:
	git submodule update && WASM_LOG=debug RUST_LOG=warn UI_SKIN=white-label yarn start:bridging

start-zero:
	git submodule update && WASM_LOG=debug RUST_LOG=warn UI_SKIN=white-label yarn start:zero

ci-build-ui: force-install
	git submodule update --init --recursive
	cd ui/white-label && yarn package

package: force-install
	UI_SKIN=white-label yarn package

package-white-label: install
	UI_SKIN=white-label yarn package

unit-test:
	cargo test -p transactor_integrity --tests --features test-utils
	cargo test -p transactor --lib --features transactor_integrity/test-utils
	cargo test -p rave_engine --all-features

# ── UI test targets (taxonomy: ui-unit / tauri — see TESTING.md) ─────────────
# Thin wrappers so every test tier runs as `make <target>` from the repo root
# (inside `nix develop`), same as the dna-unit / sweettest targets above. CI
# invokes the same targets where it can, keeping local and CI in lockstep.
.PHONY: ui-test ui-lint rust-unit tauri-build-mock tauri-build-real tauri-runonly-mock tauri-runonly-quickstart tauri-test-mock tauri-test-smoke tauri-test-mock-quickstart tauri-test-quickstart tauri-test tauri-run-mock tauri-launch-mock tauri-reset-mock

ui-test:
	yarn workspace white-label test

ui-lint:
	cd ui/white-label && npm run lint

rust-unit:
	cargo test -p unyt-app --tests

# `tauri build` names the binary after mainBinaryName.
DEV_BINARY = $(shell node -p "require('./src-tauri/tauri.conf.json').mainBinaryName")

# The tauri suite needs a purpose-built binary: MOCK (zome layer faked) for the
# mocked-* specs, REAL for the boot smoke. Both builds share
# target/debug/$(DEV_BINARY), so switching mock ↔ real always rebuilds, and
# `cargo clean -p unyt-app` forces the tauri-build asset re-embed (an
# incremental relink ships a stale frontend — tauri-ui-tests/README.md).
# `ci-prepare` stubs workdir/unyt.happ (build.rs `include_bytes!`s it) — the mock
# runtime never loads the hApp, so the empty stub is enough. (The real boot smoke
# needs the real DNA: `tauri-build-real` depends on `build`.)
tauri-build-mock: ci-prepare
	cargo clean -p unyt-app
	VITE_MOCK_CONDUCTOR=1 VITE_MIGRATION_SERVICE_URL=http://mock-migration.test \
	UNYT_JOINING_SERVICE_URL="" HOLOCHAIN_ARC_FACTOR="" VITE_DEV_FEATURES_ENABLED=true \
	yarn tauri build --debug --no-bundle --config tauri-ui-tests/tauri.test.conf.json

# The REAL boot smoke installs the app into a real conductor, so it needs the REAL DNA
# (`build` runs `yarn build:happ`), not the ci-prepare stub. That DNA pack is heavy — which is
# why the smoke is a separate target, kept OUT of the per-PR `tauri-test` (see there).
tauri-build-real: build
	cargo clean -p unyt-app
	UNYT_JOINING_SERVICE_URL="" VITE_MIGRATION_SERVICE_URL="" HOLOCHAIN_ARC_FACTOR="" \
	VITE_DEV_FEATURES_ENABLED=true \
	yarn tauri build --debug --no-bundle --config tauri-ui-tests/tauri.test.conf.json

# Run-only tiers against an ALREADY-BUILT mock binary: the scenario rides UNYT_MOCK_SCENARIO
# at LAUNCH (the mock-scenario init-script plugin sets window.__unytMockScenario), so ONE
# mock binary serves mocked-* AND every quick-start scenario — no per-scenario rebuild. Kept
# separate from the build so `tauri-test` builds the mock binary once and runs all tiers off it.
tauri-runonly-mock:
	cd tauri-ui-tests && UNYT_MOCK_RUNTIME=1 npm run test:mock

tauri-test-mock: tauri-build-mock tauri-runonly-mock

tauri-test-smoke: tauri-build-real
	cd tauri-ui-tests && npm run test:smoke

# QUICK-START: drive a flow that needs a pre-seeded network, without the ~8-step onboarding
# wizard. The scenario is chosen at LAUNCH (UNYT_MOCK_SCENARIO), so one mock binary serves
# every one — no scenario-baked build. SCENARIO must be one of QUICKSTART_SCENARIOS; every
# *-quickstart spec that isn't the named scenario's skips itself.
#   make tauri-test-mock-quickstart SCENARIO=migration-close
tauri-test-mock-quickstart: tauri-build-mock
	cd tauri-ui-tests && UNYT_MOCK_RUNTIME=1 UNYT_MOCK_SCENARIO=$(SCENARIO) \
	  npm run test:quickstart

# Every quick-start scenario, in turn — all off ONE mock binary (relaunched per scenario, no
# rebuild). QUICKSTART_SCENARIOS is the ONE place a new scenario is registered: the
# `tauri-test` umbrella below and CI both read it, so adding a scenario needs no new command
# and no CI edit — just a matching `specs/*-quickstart.test.ts` block (which skips under every
# other scenario). Override with `QUICKSTART_SCENARIOS=...`.
QUICKSTART_SCENARIOS ?= migration-close migration-open migration-paused migration-clear-watch progenitor-cold-restart fees
tauri-runonly-quickstart:
	@for s in $(QUICKSTART_SCENARIOS); do \
	  echo "=== quick-start scenario: $$s ==="; \
	  (cd tauri-ui-tests && UNYT_MOCK_RUNTIME=1 UNYT_MOCK_SCENARIO=$$s npm run test:quickstart) || exit $$?; \
	done

tauri-test-quickstart: tauri-build-mock tauri-runonly-quickstart

# The per-PR Tauri UI proof in ONE command — the mocked-* workhorse specs plus every
# quick-start scenario, all off ONE mock binary (built once; scenarios ride UNYT_MOCK_SCENARIO
# at launch, not baked). This is what CI runs, so a new mocked-* spec (glob) or a new scenario
# (QUICKSTART_SCENARIOS) is covered with no CI change. Mock-only on purpose: it needs only the
# ci-prepare stub DNA and no conductor/network, so it stays fast + reliable. The real-conductor
# boot smoke is SEPARATE (`make tauri-test-smoke`) — it needs the real DNA (`make build`) and
# boots a live conductor, too heavy/flaky to gate every PR. Tiers run in sequence (no `make -j`).
tauri-test: tauri-build-mock tauri-runonly-mock tauri-runonly-quickstart

# ── Interactive full-mock desktop app (manually experience a mocked UX) ────────
# `make tauri-run-mock [SCENARIO=<name>]` builds the fully-mocked binary and
# launches it straight into a chosen situation with ZERO real services — no lair
# password, no Holochain conductor, no external APIs:
#   - build: VITE_MOCK_CONDUCTOR=1 (frontend injects an in-memory fake client) +
#     VITE_MOCK_SCENARIO=<name> (the scenario's data, baked in).
#   - launch: UNYT_MOCK_RUNTIME=1 (Rust skips lair + conductor, emits Ready) +
#     UNYT_MOCK_SCENARIO=<name>.
# Scenarios (ui/white-label/src/services/client/mock-scenarios.ts): empty (fresh
# onboarding) | network (populated network) | migration-close (populated network +
# update banner → close-ceremony wizard) | migration-open (new-version picker + a
# restorable predecessor → join → W8 restore). Add more there. Dev-only: every mock
# gate is env-gated / dead-code-eliminated, so production/real builds are unaffected.
# Switching scenarios rebuilds (data is baked); re-running the same one is instant
# via `make tauri-launch-mock`.
SCENARIO ?= migration-close
MOCK_RUN_HOME ?= $(CURDIR)/target/mock-run/$(SCENARIO)

tauri-run-mock:
	cargo clean -p unyt-app
	VITE_MOCK_CONDUCTOR=1 VITE_MOCK_SCENARIO=$(SCENARIO) \
	VITE_MIGRATION_SERVICE_URL=http://mock-migration.test \
	UNYT_JOINING_SERVICE_URL="" HOLOCHAIN_ARC_FACTOR="" VITE_DEV_FEATURES_ENABLED=true \
	yarn tauri build --debug --no-bundle --config tauri-ui-tests/tauri.test.conf.json
	$(MAKE) tauri-launch-mock SCENARIO=$(SCENARIO)

# Launch the ALREADY-BUILT mock binary without rebuilding (re-run instantly).
# UNYT_MOCK_RUNTIME=1 skips lair/conductor; UNYT_MOCK_SCENARIO selects the state.
# Every app dir is isolated under a per-scenario XDG_* sandbox. Pass the SAME
# SCENARIO the binary was built with (the frontend data is baked at build time).
tauri-launch-mock:
	@mkdir -p "$(MOCK_RUN_HOME)/data" "$(MOCK_RUN_HOME)/cache" "$(MOCK_RUN_HOME)/config" "$(MOCK_RUN_HOME)/state"
	@echo "Launching full-mock app — scenario '$(SCENARIO)' (UNYT_MOCK_RUNTIME=1, no real services)"
	env XDG_DATA_HOME="$(MOCK_RUN_HOME)/data" XDG_CACHE_HOME="$(MOCK_RUN_HOME)/cache" \
	XDG_CONFIG_HOME="$(MOCK_RUN_HOME)/config" XDG_STATE_HOME="$(MOCK_RUN_HOME)/state" \
	UNYT_MOCK_RUNTIME=1 UNYT_MOCK_SCENARIO="$(SCENARIO)" UNYT_JOINING_SERVICE_URL="" \
	WASM_LOG="$${WASM_LOG:-warn}" RUST_LOG="$${RUST_LOG:-warn}" \
	./target/debug/$(DEV_BINARY)

# Wipe a scenario's sandbox (webview storage etc.) for a clean slate.
tauri-reset-mock:
	rm -rf "$(MOCK_RUN_HOME)"
	@echo "Reset mock sandbox for scenario '$(SCENARIO)' ($(MOCK_RUN_HOME))"

# ── CI parity targets ─────────────────────────────────────────────────────────
# Replicate the GitHub Actions Rust workflow (.github/workflows/rust.yaml)
# command-for-command, so reproducing CI lint/test failures locally is one
# command. CI invokes these same targets, so they stay in lockstep — change
# the recipe here and CI changes too.
#
# `--features transactor_integrity/test-utils` enables the gated `for_test`
# constructor so `cargo clippy --all-targets` and `cargo test` can compile the
# integrity zome's integration tests. Cross-package feature syntax requires
# workspace `resolver = "2"` (set in Cargo.toml).

# Ensure compile-time artifacts that src-tauri's `include_bytes!` requires
# exist before clippy/test. CI's lint job does not run `yarn build:happ`
# (that needs hc + wasm32 + yarn — minutes, not seconds), so we stub the
# .happ with an empty file. `include_bytes!` is satisfied; runtime would
# only fail if `happ_bundle()` were invoked, which no test does (the only
# call site is install_app at runtime in src-tauri/src/joining/mod.rs).
# The `[ ! -f ... ]` guard preserves any real .happ a local dev built.
ci-prepare:
	@mkdir -p workdir
	@if [ ! -f workdir/unyt.happ ]; then \
		echo "ci-prepare: stubbing workdir/unyt.happ (placeholder for include_bytes!)"; \
		touch workdir/unyt.happ; \
	fi

ci-fmt-check:
	cargo fmt -- --check

ci-clippy: ci-prepare
	cargo clippy --workspace --all-targets --features transactor_integrity/test-utils -- -D warnings -D clippy::disallowed_methods

# The zome crates are tested in their own invocation so their dependency graph
# matches the wasm32 build's. `holochain`, reachable only through src-tauri and
# sweettest, turns on `holochain_wasmer_common/error-as-host`, and cargo unifies
# that across every crate in one invocation. It flips `wasm_error!("...")` from
# `WasmErrorInner::Guest` to `Host`. That is the variant validation branches on
# to tell a deterministic rejection from a fetch to retry, so sharing one build
# would test the opposite of what ships.
ci-test: ci-prepare
	cargo test -p rave_engine -p transactor_integrity -p transactor --features transactor_integrity/test-utils
	cargo test --workspace --exclude sweettest --exclude rave_engine --exclude transactor_integrity --exclude transactor

# The integrity wasm's bytes set the DNA hash, so every builder must get the hashes
# dnas/alliance/build-hashes commits. Run both in the nix shell, as CI and the release do.
ci-dna-hashes:
	yarn build:dnas
	bash scripts/check-dna-hashes.sh

dna-hashes:
	yarn build:dnas
	bash scripts/check-dna-hashes.sh --write

# Joining service (local dev + production deploy)
JOINING_SERVICE_DIR ?= ../../joining-service

start-joining:
	@CONFIG=$$(realpath joining-config.test.json 2>/dev/null || realpath joining-config.example.json); \
	echo "Starting joining-service with $$CONFIG"; \
	cd $(JOINING_SERVICE_DIR) && npx tsx src/server.ts "$$CONFIG"

stop-joining:
	@pkill -f "tsx.*server.ts.*joining-config" 2>/dev/null && echo "Stopped" || echo "Not running"

deploy-joining:
	@CONFIG=$$(realpath joining-config.prod.json 2>/dev/null || realpath joining-config.prod.example.json); \
	SIGNING_KEY_FILE=$$(realpath signing-key.hex 2>/dev/null); \
	./deploy/joining/deploy.sh all --config-file "$$CONFIG" --signing-key-file "$$SIGNING_KEY_FILE"

# Remove zero-length .rlib files left by interrupted builds.
# These cause "memory map must have a non-zero length" cargo errors.
fix-artifacts:
	@find target -name '*.rlib' -empty -delete 2>/dev/null || true

clean:
	rm -rf node_modules
	rm -rf target
	rm -rf tests/node_modules
	rm -rf ui/*/node_modules
	rm -rf ui/*/dist.zip
	rm -rf ui/*/dist
	rm -rf workdir/*.happ
	rm -rf workdir/*.webhapp
	rm -rf dnas/*/workdir/*.dna
	rm -rf .hc*

# ── Tauri targets ──────────────────────────────────────────────────────

TAURI_SIGNING_PRIVATE_KEY ?= $(CURDIR)/.tauri/test.key
TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?=

# Sandboxed dev launch — app data, lair, conductor, and logs live under
# .dev-sandbox/<label> (scripts/dev-sandbox.sh), never an installed Unyt Dev's
# folders, so it is safe to run alongside one.
launch-tauri: install fix-artifacts
	yarn build:happ
	yarn launch:tauri

# Persistent, password-free variant of launch-tauri — the fast loop for iterating
# the working-tree UI against a live direct-mode conductor. The sandboxed conductor
# + agent survive restarts (UNYT_PERSISTENT_DEV) and lair unlocks with no prompt
# (UNYT_BYPASS_PASSWORD), so you onboard once and every relaunch lands on the
# dashboard; `tauri dev` hot-reloads the UI from Vite (full page reload, no Lit HMR).
# `make sandbox-clean` resets to a fresh identity. (Direct mode has no admin socket,
# so an external browser can't attach — this IS the supported live-app UI loop.)
launch-tauri-persist: install fix-artifacts
	yarn build:happ
	UNYT_PERSISTENT_DEV=1 UNYT_BYPASS_PASSWORD=1 yarn launch:tauri

# Two isolated agents side by side (own sandbox, UI port, conductor; single-instance
# off via AGENT_ID). Prefix UNYT_PERSISTENT_DEV=1 to keep the conductor across restarts.
launch-tauri-multi: install fix-artifacts
	yarn build:happ
	yarn launch:tauri:multi

# Wipe all sandboxed dev/test app data (forces a clean identity next launch).
sandbox-clean:
	rm -rf .dev-sandbox

launch-android: install
	yarn launch:android

# APP_CONFIG names the app: a Tauri config file merged over src-tauri/tauri.conf.json. Without one,
# the build is the developer app tauri.conf.json describes.
build-linux: build-linux-default

build-linux-default build-linux-zero: install fix-artifacts
	HOLOCHAIN_ARC_FACTOR="$(if $(filter %-zero,$@),0)" \
	TAURI_SIGNING_PRIVATE_KEY="$(TAURI_SIGNING_PRIVATE_KEY)" \
	TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(TAURI_SIGNING_PRIVATE_KEY_PASSWORD)" \
	yarn tauri build --bundles deb $(if $(APP_CONFIG),--config "$(APP_CONFIG)")

# Local-testnet build (emulate-ci-release `build`):
# a production-shaped, SELF-CONTAINED AppImage for the local stack, built with the
# SYSTEM toolchain (rustup + the WebKitGTK/tauri apt deps — NOT `nix develop`, so the
# binary links the host WebKitGTK and renders natively like a .deb). The only nix step
# is the `unyt.happ` hc+wasm pack, built once via `nix develop -c make build` and
# required here (this target is deliberately non-nix and does not build it).
#
# Isolation from Unyt Dev and every released app: src-tauri/tauri.testnet.conf.json (--config)
# gives the build its own identifier, productName, mainBinaryName and deep-link scheme, and
# build.rs reads the merged config, so the conductor + lair data live under
# ~/.local/share/co.unyt.unyt-app.testnet/, never Unyt Dev's dir.
# The `testnet` cargo feature bakes the software-render + local-rendezvous env in run()
# so the AppImage "just runs" (no manual env exports).
#
# Open network mode (empty UNYT_JOINING_SERVICE_URL), local migration router baked
# (VITE_MIGRATION_SERVICE_URL), no signing. VERSION overrides BOTH the
# Tauri bundle version AND the app's INTERNAL version (get_version() and the per-lineage data
# dir ~/.local/share/co.unyt.unyt-app.testnet/<major.minor>/) via UNYT_TESTNET_VERSION,
# baked into get_version() under the `testnet` feature. That is what lets a successor build
# (local-b) land in its own data dir so the app detects a newer version and migrates. The UI takes
# its __APP_VERSION__ from the `--config '{"version":…}'` below, which tauri hands vite as
# TAURI_CONFIG, and derives the migration lock's per-lineage scope from it. A leading
# `v` is stripped (VERSION=v0.2.0 -> 0.2.0). Default (unset): the crate version in Cargo.toml /
# tauri.conf.json (0.x). BUNDLES defaults to appimage; deb stays available (BUNDLES="appimage,deb").
BUNDLES ?= appimage
VERSION ?=
# Normalize an optional leading "v" so the value is valid semver for both the Tauri bundle
# version and the baked-in UNYT_TESTNET_VERSION that get_version()/the data dir read.
TESTNET_VERSION := $(patsubst v%,%,$(strip $(VERSION)))
build-linux-testnet: install fix-artifacts
	@if [ ! -s workdir/unyt.happ ]; then \
		echo "ERROR: workdir/unyt.happ is missing or empty — the local-testnet build embeds the real hApp."; \
		echo "       Build it once (the only nix step): nix develop -c make build"; \
		exit 1; \
	fi
	HOLOCHAIN_ARC_FACTOR="" UNYT_JOINING_SERVICE_URL="" \
	VITE_MIGRATION_SERVICE_URL=http://localhost:8787 VITE_DEV_FEATURES_ENABLED=true \
	UNYT_TESTNET_VERSION=$(TESTNET_VERSION) \
	yarn tauri build --features testnet --bundles $(BUNDLES) \
		--config src-tauri/tauri.testnet.conf.json \
		$(if $(TESTNET_VERSION),--config '{"version":"$(TESTNET_VERSION)"}')

build-android: install
	yarn tauri android build --debug

build-android-release: install
	yarn tauri android build

build-android-full: install
	HOLOCHAIN_ARC_FACTOR=0 nix develop --accept-flake-config .#androidDev --command bash -c "make build-android-release"
