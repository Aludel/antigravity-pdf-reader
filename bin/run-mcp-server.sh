#!/usr/bin/env bash
# Start the pdf-reader MCP server with a Python 3 interpreter that has `mcp`
# and preferably `pymupdf` (falls back to `pypdf`).
# Set PDF_READER_PYTHON to force a specific interpreter.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVER="${PLUGIN_ROOT}/server/mcp_server.py"

candidates=(
  "${PDF_READER_PYTHON:-}"
  "/opt/miniconda3/bin/python3"
  "${HOME}/miniconda3/bin/python3"
  "${HOME}/anaconda3/bin/python3"
  "/opt/homebrew/bin/python3"
  "/usr/local/bin/python3"
  "$(command -v python3 || true)"
)

fallback=""
for py in "${candidates[@]}"; do
  [[ -n "${py}" && -x "${py}" ]] || continue
  "${py}" -c "import mcp" >/dev/null 2>&1 || continue
  if "${py}" -c "import pymupdf" >/dev/null 2>&1 || "${py}" -c "import fitz" >/dev/null 2>&1; then
    exec "${py}" "${SERVER}" "$@"
  fi
  if [[ -z "${fallback}" ]] && "${py}" -c "import pypdf" >/dev/null 2>&1; then
    fallback="${py}"
  fi
done

if [[ -n "${fallback}" ]]; then
  exec "${fallback}" "${SERVER}" "$@"
fi

echo "pdf-reader: No Python 3 with 'mcp' and 'pymupdf' (or 'pypdf') found. Install with: pip install mcp pymupdf" >&2
exit 1
