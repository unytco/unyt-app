#!/usr/bin/env bash
#
# Cloudflare Workers deployment for the Unyt joining service.
#
# Usage:
#   ./deploy/joining/deploy.sh <command> [options]
#
# Commands:
#   setup       One-time: create KV namespace, generate wrangler.toml from template
#   deploy      Set CONFIG_JSON secret (+ optional SIGNING_KEY_HEX), then deploy worker
#   all         setup + deploy
#
# Options:
#   --config-file <path>       Path to service config JSON (required for deploy/all)
#   --worker-name <name>       Override worker name (default: from wrangler.toml)
#   --signing-key-file <path>  Path to hex seed file for membrane proofs (optional)
#
# Environment:
#   CLOUDFLARE_ACCOUNT_ID   Required for setup and deploy
#   CLOUDFLARE_API_TOKEN    Required for setup and deploy

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WRANGLER_TOML="$SCRIPT_DIR/wrangler.toml"
WRANGLER_EXAMPLE="$SCRIPT_DIR/wrangler.example.toml"

log_info()  { echo -e "\033[0;32m[INFO]\033[0m $*"; }
log_error() { echo -e "\033[0;31m[ERROR]\033[0m $*"; }

CONFIG_FILE=""
WORKER_NAME=""
SIGNING_KEY_FILE=""

parse_args() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --config-file)   CONFIG_FILE="$2"; shift 2 ;;
            --worker-name)   WORKER_NAME="$2"; shift 2 ;;
            --signing-key-file) SIGNING_KEY_FILE="$2"; shift 2 ;;
            *)               shift ;;
        esac
    done
}

# check_cf_env() {
#     if [ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ] || [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
#         log_error "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set"
#         exit 1
#     fi
#     export CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN
# }

worker_name_args() {
    if [ -n "$WORKER_NAME" ]; then
        echo "--name $WORKER_NAME"
    fi
}

# --- setup ---
cmd_setup() {
    # check_cf_env

    # if [ ! -f "$WRANGLER_TOML" ]; then
    #     if [ ! -f "$WRANGLER_EXAMPLE" ]; then
    #         log_error "No wrangler.example.toml found at $WRANGLER_EXAMPLE"
    #         exit 1
    #     fi
    #     cp "$WRANGLER_EXAMPLE" "$WRANGLER_TOML"
    #     log_info "Created wrangler.toml from template"
    # fi

    # log_info "Creating KV namespace..."
    # local kv_output
    # kv_output=$(npx wrangler kv namespace create SESSIONS \
    #     --config "$WRANGLER_TOML" 2>&1) || true
    # echo "$kv_output"

    # local kv_id
    # kv_id=$(echo "$kv_output" | grep -oP 'id = "\K[^"]+' | head -1 || true)
    # if [ -n "$kv_id" ]; then
    #     sed -i "s/REPLACE_WITH_KV_NAMESPACE_ID/$kv_id/" "$WRANGLER_TOML"
    #     log_info "KV namespace ID: $kv_id"
    # else
    #     log_info "Could not extract KV namespace ID (may already exist). Check output above."
    # fi

    local preview_output
    preview_output=$(npx wrangler kv namespace create SESSIONS --preview \
        --config "$WRANGLER_TOML" 2>&1) || true
    local preview_id
    preview_id=$(echo "$preview_output" | grep -oP 'id = "\K[^"]+' | head -1 || true)
    if [ -n "$preview_id" ]; then
        sed -i "s/REPLACE_WITH_PREVIEW_KV_NAMESPACE_ID/$preview_id/" "$WRANGLER_TOML"
        log_info "Preview KV namespace ID: $preview_id"
    fi

    log_info "Setup complete. Verify KV namespace IDs in $WRANGLER_TOML"
}

# --- deploy ---
cmd_deploy() {
    # check_cf_env

    if [ -z "$CONFIG_FILE" ]; then
        log_error "--config-file is required for deploy"
        exit 1
    fi

    if [ ! -f "$CONFIG_FILE" ]; then
        log_error "Config file not found: $CONFIG_FILE"
        exit 1
    fi

    if [ ! -f "$WRANGLER_TOML" ]; then
        log_error "wrangler.toml not found. Run 'setup' first."
        exit 1
    fi

    log_info "Setting CONFIG_JSON secret..."
    # shellcheck disable=SC2046
    cat "$CONFIG_FILE" | npx wrangler secret put CONFIG_JSON \
        --config "$WRANGLER_TOML" $(worker_name_args) 2>&1 || {
        log_error "Failed to set CONFIG_JSON secret"
        exit 1
    }

    if [ -n "$SIGNING_KEY_FILE" ]; then
        if [ ! -f "$SIGNING_KEY_FILE" ]; then
            log_error "Signing key file not found: $SIGNING_KEY_FILE"
            exit 1
        fi
        log_info "Setting SIGNING_KEY_HEX secret..."
        # shellcheck disable=SC2046
        cat "$SIGNING_KEY_FILE" | npx wrangler secret put SIGNING_KEY_HEX \
            --config "$WRANGLER_TOML" $(worker_name_args) 2>&1 || {
            log_error "Failed to set SIGNING_KEY_HEX secret"
            exit 1
        }
    fi

    log_info "Deploying worker..."
    # shellcheck disable=SC2046
    npx wrangler deploy \
        --config "$WRANGLER_TOML" $(worker_name_args)

    log_info "Deployment complete"
}

# --- main ---
COMMAND="${1:-}"
shift || true
parse_args "$@"

case "$COMMAND" in
    setup)  cmd_setup ;;
    deploy) cmd_deploy ;;
    all)    cmd_setup; cmd_deploy ;;
    *)
        echo "Usage: $0 {setup|deploy|all} [--config-file <path>] [--worker-name <name>] [--signing-key-file <path>]"
        exit 1
        ;;
esac
