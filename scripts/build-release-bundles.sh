#!/usr/bin/env bash
# Package only tracked runtime files from the checked-out commit.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ $# != 1 ]]; then
  echo "Usage: $0 OUTPUT_DIRECTORY" >&2
  exit 2
fi
version=$(python3 scripts/check-release.py)
out=$1
mkdir -p "$out"
files=(
  .agents .claude-plugin assets bin integrations rules server sidecars skills
  docs/reader-conversation.md docs/question-flows.md
  CHANGELOG.md LICENSE PRIVACY.md README.md README.zh-CN.md SECURITY.md
  THIRD_PARTY_NOTICES.md manifest.json mcp_config.json package.json plugin.json requirements.txt
)
# Omit server.json itself: it records the checksum of the resulting MCPB.
git archive --format=zip -9 -o "$out/pdf-reader-v$version.mcpb" HEAD -- "${files[@]}"
git archive --format=zip -9 --prefix=pdf-reader/ -o "$out/pdf-reader-v$version.zip" HEAD -- "${files[@]}"
