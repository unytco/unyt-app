#!/usr/bin/env bash
# Writes changed=true to $GITHUB_OUTPUT when the push or pull request touches a path one of
# the glob pathspecs matches, else changed=false:
#   scripts/ci-changed.sh '**/*.rs' Makefile dnas
# On a pull request HEAD is GitHub's merge commit, so HEAD^1 is the base.
# A diff git cannot take counts as a change, so a job is never skipped by mistake.
set -u

if [ "$GITHUB_EVENT_NAME" = pull_request ]; then
  base=HEAD^1
else
  base=$BEFORE
fi

# These flags make git read trees only, which a blob-less clone holds.
if ! files=$(git --glob-pathspecs diff --name-only --no-renames --ignore-submodules=none "$base" HEAD -- "$@"); then
  echo "::warning::Cannot diff $base against HEAD, so every job runs."
  files=error
fi

if [ -n "$files" ]; then
  echo changed=true
else
  echo changed=false
fi >>"$GITHUB_OUTPUT"
