#!/usr/bin/env bash
set -euo pipefail

# Download and vendor offline KaTeX (JS, CSS, LICENSE, and woff2 fonts) into sidecars/reader/vendor/katex/
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KATEX_VERSION="${1:-0.16.21}"
DEST="$ROOT/sidecars/reader/vendor/katex"

TMPD="$(mktemp -d)"
trap 'rm -rf "$TMPD"' EXIT

echo "Downloading katex@${KATEX_VERSION}..."
(cd "$TMPD" && npm pack "katex@${KATEX_VERSION}" --silent && tar -xzf katex-*.tgz)

mkdir -p "$DEST/fonts"
cp "$TMPD/package/dist/katex.min.js" "$TMPD/package/dist/katex.min.css" "$TMPD/package/LICENSE" "$DEST/"
cp "$TMPD/package/dist/fonts/"*.woff2 "$DEST/fonts/"

echo "Vendored offline KaTeX ${KATEX_VERSION} into ${DEST}"
