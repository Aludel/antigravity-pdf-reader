#!/usr/bin/env bash
# Run immediately before publishing. Check an annotated tag's peeled commit,
# or the direct object for a lightweight tag.
set -euo pipefail
ref=${1:?Provide the full release tag ref}
commit=${2:?Provide the expected event SHA}
remote=${3:-origin}
if [[ ! "$ref" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ || ! "$commit" =~ ^[[:xdigit:]]{40}$ ]]; then
  echo "Expected a stable release ref and a full commit SHA" >&2
  exit 1
fi
refs=$(git ls-remote --exit-code "$remote" "$ref" "$ref^{}")
actual=$(awk -v ref="$ref" '$2 == ref { direct=$1 } $2 == ref "^{}" { peeled=$1 }
  END { print peeled ? peeled : direct }' <<< "$refs")
if [[ "$actual" != "$commit" ]]; then
  printf 'Release ref %s points to %s, not event commit %s\n' "$ref" "${actual:-<missing>}" "$commit" >&2
  exit 1
fi
