#!/usr/bin/env bash
# Fails unless the DNA `yarn build:dnas` built has the hashes dnas/alliance/build-hashes commits:
#   scripts/check-dna-hashes.sh [--write]
# --write puts this build's hashes in that file instead. Needs hc, so it runs in the nix shell, which
# is where CI and the release build the DNA.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
committed="$ROOT/dnas/alliance/build-hashes"
wasm="$ROOT/target/wasm32-unknown-unknown/release/transactor_integrity.wasm"
dna="$ROOT/dnas/alliance/workdir/alliance.dna"

sha="$(sha256sum <"$wasm")"
built="sha256 of transactor_integrity.wasm: ${sha%% *}
DNA hash of alliance.dna: $(hc dna hash "$dna")"

if [ "${1:-}" = --write ]; then
  printf '%s\n' "$built" >"$committed"
elif ! diff "$committed" <(printf '%s\n' "$built"); then
  echo "::error::this build of the DNA does not have the hashes dnas/alliance/build-hashes commits. A change to the DNA updates that file in the same pull request: run \`nix develop -c make dna-hashes\` and commit it." >&2
  exit 1
fi
