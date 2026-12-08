#!/usr/bin/env bash
# Run a command with the app's data / cache / config / state relocated into an
# isolated per-label sandbox, so a dev or test run never touches the installed
# app's folders (~/.local/share/co.unyt.unyt-app.dev, ~/.cache/..., etc.).
#
# Everything the app persists — the lair keystore, conductor data, the agent-key
# file, logs, and webview storage — resolves through XDG_*_HOME (Tauri's
# app_local_data_dir/app_log_dir and app_dirs2 all honor it), so overriding those
# four variables fully separates the run. cargo uses ~/.cargo, not XDG, so the
# build is unaffected.
#
# Usage:  scripts/dev-sandbox.sh <label> <command...>
#   <label>  names the sandbox dir (e.g. agent1); distinct labels are isolated
#            from each other and from the installed app.
# Override the sandbox root with UNYT_SANDBOX_HOME (default: <repo>/.dev-sandbox).
# Wipe with `make sandbox-clean`.
set -euo pipefail

label="${1:?usage: dev-sandbox.sh <label> <command...>}"
shift

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="${UNYT_SANDBOX_HOME:-$repo_root/.dev-sandbox}/$label"
mkdir -p "$root"/{data,cache,config,state}

echo "[dev-sandbox] $label -> $root (installed app untouched)" >&2
exec env \
  XDG_DATA_HOME="$root/data" \
  XDG_CACHE_HOME="$root/cache" \
  XDG_CONFIG_HOME="$root/config" \
  XDG_STATE_HOME="$root/state" \
  "$@"
