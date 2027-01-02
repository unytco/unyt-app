#!/usr/bin/env bash
# Usage: keep-file.sh <file> <command> [args...]
# Runs the command, then puts <file> back as it was before the command, or removes it if it was
# not there. Exits with the command's status, or fails and keeps the old copy beside <file> when
# it cannot put it back.
set -u
file=$1
shift
if [ -e "$file" ]; then
  kept=$(mktemp "$file.XXXXXX") || exit 1
  cp -p "$file" "$kept" || { rm -f "$kept"; exit 1; }
  trap 'mv -f "$kept" "$file" || { echo "keep-file.sh: the old $file is at $kept" >&2; exit 1; }' EXIT
else
  trap 'rm -f "$file"' EXIT
fi
# A trapped signal waits for the command to end, so the file is put back after the command
# last writes it.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
"$@"
