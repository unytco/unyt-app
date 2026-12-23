#!/usr/bin/env bash
# Assert every place the app's version is written agrees, then echo that version to stdout.
#
# src-tauri/Cargo.toml's [package] version is the SOURCE OF TRUTH. It compiles in as
# CARGO_PKG_VERSION, and get_version() turns it into the app id and the on-disk data directory
# (src-tauri/src/app_config.rs, src-tauri/src/joining/mod.rs, src-tauri/src/runtime/boot/holochain.rs),
# so it is the string that decides which chains a build reattaches to. It is a literal rather than
# inherited from the workspace, so it can drift from the rest and nothing else would notice.
#
# unyt_cli takes version.workspace = true, so the workspace root governs it. The lock entries are
# checked too, since a bump that skips `cargo update` leaves them behind: src-tauri is a workspace
# of its own, so unyt-app is in src-tauri/Cargo.lock and unyt_cli in Cargo.lock. The zome crates are
# left out: an X.Y.0 release alone sets their version, since it reaches the DNA through the wasm.
#
# Usage:  scripts/check-version.sh
# Exit 0 and echo the version (e.g. "0.105.0") on agreement; non-zero and a reason on a mismatch.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() { echo "check-version: $*" >&2; exit 1; }

command -v jq >/dev/null || fail "jq is required to read src-tauri/tauri.conf.json"

# The version under one manifest section. A '[...]' header resets the flag, so a version key under
# any other table can never be read in its place.
manifest_version() { # <file> <section>
  awk -v sec="$2" -F'"' '
    /^\[/ { in_s = ($0 == "[" sec "]") }
    in_s && /^[[:space:]]*version[[:space:]]*=/ { print $2; exit }
  ' "$1"
}

# The version a lock records for one package. In the lock the version line follows the name.
lock_version() { # <lock relative to ROOT> <package name>
  awk -v name="$2" -F'"' '
    $0 == "name = \"" name "\"" { getline; if ($0 ~ /^version = /) print $2; exit }
  ' "$ROOT/$1"
}

app="$(manifest_version "$ROOT/src-tauri/Cargo.toml" package)"
[ -n "$app" ] || fail "could not read [package] version from src-tauri/Cargo.toml"

conf="$(jq -r '.version // empty' "$ROOT/src-tauri/tauri.conf.json")"
[ -n "$conf" ] || fail "could not read .version from src-tauri/tauri.conf.json"
[ "$conf" = "$app" ] ||
  fail "src-tauri/tauri.conf.json is $conf, but the app version is $app"

workspace="$(manifest_version "$ROOT/Cargo.toml" workspace.package)"
[ -n "$workspace" ] || fail "could not read [workspace.package] version from Cargo.toml"
[ "$workspace" = "$app" ] ||
  fail "[workspace.package] is $workspace, but the app version is $app"

for entry in src-tauri/Cargo.lock:unyt-app Cargo.lock:unyt_cli; do
  lock="${entry%%:*}" pkg="${entry#*:}"
  locked="$(lock_version "$lock" "$pkg")"
  [ -n "$locked" ] || fail "$lock has no version for $pkg"
  [ "$locked" = "$app" ] ||
    fail "$lock has $pkg at $locked, but the app version is $app. Run 'cargo update --workspace' in its workspace."
done

echo "$app"
