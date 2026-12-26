#!/usr/bin/env bash
set -euo pipefail
# A tree, not a commit, keeps Git commit metadata out of the tar header.
tree=$(git rev-parse 'HEAD^{tree}')
mapfile -t files < <(git show "$tree:packaging/source.txt")
[[ ${#files[@]} -gt 0 ]]
for file in "${files[@]}"; do
  [[ $file =~ ^[][a-zA-Z0-9._/-]+$ && $file != /* && $file != *../* ]] || { echo "Invalid source path: $file" >&2; exit 1; }
done
git --literal-pathspecs ls-tree -r "$tree" -- "${files[@]}" | awk '$1 !~ /^100(644|755)$/ {exit 1} {print $4}' | diff -u <(printf '%s\n' "${files[@]}") - >&2
git --literal-pathspecs archive --format=tar --mtime=2000-01-01T00:00:00Z "$tree" -- "${files[@]}"
