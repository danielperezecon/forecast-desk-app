#!/bin/sh
# Local, read-only inventory. Never print account names, tokens, remotes or paths.
set -eu
for bin in node npm git gh codex make docker kubectl psql; do
  if command -v "$bin" >/dev/null 2>&1; then
    printf '%-10s present\n' "$bin"
  else
    printf '%-10s absent\n' "$bin"
  fi
done
if command -v node >/dev/null 2>&1; then node --version; fi
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf '%s\n' 'Git working copy found.'
  if git remote get-url origin >/dev/null 2>&1; then echo 'An origin is configured. Target and permissions unverified.'; fi
else
  printf '%s\n' 'No Git working copy detected. Offline demo can still run.'
fi
printf '%s\n' 'Presence only. Verify repository access and CI separately.'
