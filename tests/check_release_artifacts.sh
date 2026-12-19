#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
root=$PWD
version=${1:?Supply the checked release version}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
smoke="$root/tests/release_artifact_smoke.py"

for spec in "wheel:-py3-none-any.whl" "sdist:.tar.gz"; do
  name=${spec%%:*}
  pkg="$root/dist/antigravity_pdf_reader-$version${spec#*:}"
  test -f "$pkg"
  python -m venv "$work/$name"
  py="$work/$name/bin/python"
  "$py" -m pip install "$pkg"
  "$py" "$smoke" python "$version" "$root/manifest.json"
done

unzip -q "$root/dist/pdf-reader-v$version.mcpb" -d "$work/mcpb"
unzip -q "$root/dist/pdf-reader-v$version.zip" -d "$work/zip"
for spec in "mcpb:$work/mcpb" "zip:$work/zip/pdf-reader"; do
  kind=${spec%%:*}
  bundle=${spec#*:}
  python -m venv "$work/${kind}-venv"
  py="$work/${kind}-venv/bin/python"
  "$py" -m pip install -r "$bundle/requirements.txt"
  "$py" "$smoke" "$kind" "$version" "$root/manifest.json" "$bundle"
done
(
  cd "$root/dist"
  sha256sum "antigravity_pdf_reader-$version"-* "antigravity_pdf_reader-$version.tar.gz" \
    "pdf-reader-v$version.mcpb" "pdf-reader-v$version.zip" > SHA256SUMS
)
